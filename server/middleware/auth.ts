/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Autenticação do servidor. A identidade vem de sessões próprias (`st1.*`, cookie ou x-session-id)
 * e de tokens de acesso móvel (`syse_*`). A base de dados é o Cloudflare D1 (ver server/db/store.ts).
 */

import { Request, Response, NextFunction } from 'express';
import { getSession } from '../security/authManager';
import { enrichRequestContext } from '../security/logger';
import { firestore } from '../db/store';

/** Fachada de documentos (API tipo Firestore-admin) sobre D1. */
export function getFirestoreInstance(): typeof firestore {
  return firestore;
}

export interface AuthenticatedUser {
  uid: string;
  email: string;
  nome?: string;
  role: 'super_admin' | 'tenant_admin' | 'admin' | 'director' | 'docente' | 'pai' | 'estudante' | 'finance' | string;
  tenant_id: string;
  must_reset_password?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      requestId?: string;
    }
  }
}

interface CachedAuthResolution {
  user: AuthenticatedUser;
  cachedAt: number;
}
const authResolutionCache = new Map<string, CachedAuthResolution>();
const revocationCheckCache = new Map<string, { revokedAfter: number; checkedAt: number }>();
const AUTH_RESOLUTION_CACHE_TTL_MS = 10_000;
const REVOCATION_CACHE_TTL_MS = 5_000;

export function invalidateAuthResolutionCache(uidOrEmail?: string): void {
  if (!uidOrEmail) {
    authResolutionCache.clear();
    revocationCheckCache.clear();
    return;
  }
  const needle = uidOrEmail.toLowerCase();
  for (const key of authResolutionCache.keys()) {
    if (key.toLowerCase().includes(needle)) {
      authResolutionCache.delete(key);
    }
  }
  revocationCheckCache.delete(uidOrEmail);
}

function assertNotRevokedByTimestamp(revokedAfter: number, decoded: any): void {
  const authTimeMs = typeof decoded.auth_time === 'number' ? decoded.auth_time * 1000 : 0;
  // Only invalidate if token was issued strictly before revocation (>1s margin for clock skew)
  if (revokedAfter > 0 && authTimeMs > 0 && authTimeMs + 1000 < revokedAfter) {
    const revErr: any = new Error('Token revogado.');
    revErr.code = 'auth/id-token-revoked';
    throw revErr;
  }
}

/**
 * Resolves authoritative role, tenant_id, and revocation state from Firestore when
 * custom claims are absent or stale.
 */
export async function resolveUserAuthorizationFromFirestore(decoded: any): Promise<AuthenticatedUser> {
  const uid = String(decoded.uid || '');
  const email = String(decoded.email || '').trim().toLowerCase();
  const claimRole = String(
    decoded.role || decoded.tipo || (decoded.super_admin ? 'super_admin' : '')
  ).trim();
  const claimTenant = String(decoded.tenant_id || decoded.tenantId || '').trim();
  const claimMustReset = Boolean(decoded.must_reset_password || decoded.requer_alteracao_senha);

  const db = getFirestoreInstance();
  const cacheKey = `${uid}::${email}`;
  const now = Date.now();
  const cached = authResolutionCache.get(cacheKey);
  const cachedRev = uid ? revocationCheckCache.get(uid) : undefined;

  if (cached && now - cached.cachedAt < AUTH_RESOLUTION_CACHE_TTL_MS) {
    if (uid && (!cachedRev || now - cachedRev.checkedAt >= REVOCATION_CACHE_TTL_MS)) {
      try {
        const revSnap = await db.collection('user_revocations').doc(uid).get();
        const revokedAfter = revSnap.exists ? Number(revSnap.data()?.revokedAfter || 0) : 0;
        revocationCheckCache.set(uid, { revokedAfter, checkedAt: now });
        assertNotRevokedByTimestamp(revokedAfter, decoded);
      } catch (err: any) {
        if (err?.code === 'auth/id-token-revoked') throw err;
      }
    } else if (cachedRev) {
      assertNotRevokedByTimestamp(cachedRev.revokedAfter, decoded);
    }
    return cached.user;
  }

  let isActiveSuperAdmin = false;
  let isExplicitlyRevokedSuper = false;
  let resolvedRole = claimRole;
  let resolvedTenant = claimTenant;
  let mustReset = claimMustReset;
  let resolvedNome = String(decoded.name || decoded.displayName || '').trim();
  if (resolvedNome.includes('@')) resolvedNome = '';

  try {
    const [
      revSnap,
      ownershipSnap,
      bootstrapSnap,
      superByUidSnap,
      userByUidSnap,
      superByEmailSnap,
      usersByEmailSnap,
    ] = await Promise.all([
      uid ? db.collection('user_revocations').doc(uid).get().catch(() => null) : Promise.resolve(null),
      db.collection('system_config').doc('ownership').get().catch(() => null),
      db.collection('system_config').doc('bootstrap').get().catch(() => null),
      uid ? db.collection('superusers').doc(uid).get().catch(() => null) : Promise.resolve(null),
      uid ? db.collection('users').doc(uid).get().catch(() => null) : Promise.resolve(null),
      email ? db.collection('superusers').where('email', '==', email).limit(5).get().catch(() => null) : Promise.resolve(null),
      email ? db.collection('users').where('email', '==', email).limit(5).get().catch(() => null) : Promise.resolve(null),
    ]);

    if (uid && revSnap) {
      const revokedAfter = revSnap.exists ? Number(revSnap.data()?.revokedAfter || 0) : 0;
      if (revocationCheckCache.size > 5000) revocationCheckCache.clear();
      revocationCheckCache.set(uid, { revokedAfter, checkedAt: now });
      assertNotRevokedByTimestamp(revokedAfter, decoded);
    }

    const ownerEmail = String(ownershipSnap?.exists ? ownershipSnap.data()?.currentOwnerEmail || '' : '')
      .trim()
      .toLowerCase();
    const bootstrapData = bootstrapSnap?.exists ? bootstrapSnap.data() : null;
    const bootstrapPrimaryEmail = String(bootstrapData?.primarySuperadminEmail || '')
      .trim()
      .toLowerCase();
    const isBootstrapActiveOwner =
      Boolean(bootstrapData?.initialized) &&
      Boolean(bootstrapPrimaryEmail) &&
      bootstrapPrimaryEmail === email &&
      (!ownerEmail || ownerEmail === email);

    if (superByUidSnap?.exists) {
      const sData = superByUidSnap.data();
      if (sData?.ativo !== false && sData?.active !== false) {
        isActiveSuperAdmin = true;
        if (!resolvedNome && sData?.nome && !String(sData.nome).includes('@')) {
          resolvedNome = String(sData.nome).trim();
        }
      }
    }

    if (!isActiveSuperAdmin && superByEmailSnap && !superByEmailSnap.empty) {
      const activeSuperDoc = superByEmailSnap.docs.find((d: any) => {
        const sData = d.data();
        return sData?.ativo !== false && sData?.active !== false;
      });
      if (activeSuperDoc) {
        isActiveSuperAdmin = true;
        const sNome = activeSuperDoc.data()?.nome;
        if (!resolvedNome && sNome && !String(sNome).includes('@')) {
          resolvedNome = String(sNome).trim();
        }
      }
    }

    if (!isActiveSuperAdmin && email && ((ownerEmail && ownerEmail === email) || isBootstrapActiveOwner)) {
      isActiveSuperAdmin = true;
    }

    // Check users docs (by UID and email)
    let matchedUserData: any = userByUidSnap?.exists ? userByUidSnap.data() : null;
    if (!matchedUserData && usersByEmailSnap && !usersByEmailSnap.empty) {
      const activeSuperUserDoc = usersByEmailSnap.docs.find((d: any) => {
        const u = d.data();
        return (u?.role === 'super_admin' || u?.role === 'superadmin' || u?.tipo === 'super_admin') && u?.ativo !== false;
      });
      const anyActiveDoc = usersByEmailSnap.docs.find((d: any) => d.data()?.ativo !== false);
      matchedUserData = (activeSuperUserDoc || anyActiveDoc || usersByEmailSnap.docs[0]).data();
    }

    if (matchedUserData) {
      const candidateNome = String(matchedUserData.nome || matchedUserData.name || '').trim();
      if (candidateNome && !candidateNome.includes('@')) {
        resolvedNome = candidateNome;
      }
    }

    if (!isActiveSuperAdmin && matchedUserData) {
      const uRole = String(matchedUserData.tipo || matchedUserData.role || '').trim();
      if ((uRole === 'super_admin' || uRole === 'superadmin') && matchedUserData.ativo !== false) {
        isActiveSuperAdmin = true;
      } else if (uRole === 'revoked_superadmin') {
        isExplicitlyRevokedSuper = true;
      } else {
        if (matchedUserData.ativo === false) {
          const disErr: any = new Error('Esta conta foi desativada.');
          disErr.code = 'auth/user-disabled';
          throw disErr;
        }
        resolvedRole = uRole || resolvedRole || 'estudante';
        resolvedTenant = String(matchedUserData.tenant_id || matchedUserData.tenantId || resolvedTenant || 'default');
        mustReset = mustReset || Boolean(matchedUserData.mustChangePassword || matchedUserData.requer_alteracao_senha);
      }
    }

    // Check assistentes & support_agents tables when user is support staff (or has no non-support role yet)
    if (!isActiveSuperAdmin && (resolvedRole === 'suporte' || !resolvedRole || resolvedRole === 'estudante')) {
      const [assistUidSnap, assistEmailSnap, supUidSnap, supEmailSnap] = await Promise.all([
        uid ? db.collection('assistentes').doc(uid).get().catch(() => null) : Promise.resolve(null),
        email ? db.collection('assistentes').where('email', '==', email).limit(2).get().catch(() => null) : Promise.resolve(null),
        uid ? db.collection('support_agents').where('uid', '==', uid).limit(2).get().catch(() => null) : Promise.resolve(null),
        email ? db.collection('support_agents').where('email', '==', email).limit(2).get().catch(() => null) : Promise.resolve(null),
      ]);

      const assistData = assistUidSnap?.exists
        ? assistUidSnap.data()
        : assistEmailSnap && !assistEmailSnap.empty
        ? assistEmailSnap.docs[0].data()
        : null;

      if (assistData && assistData.activo === false) {
        const disErr: any = new Error('A conta de assistente foi desactivada pelo Superadministrador.');
        disErr.code = 'auth/user-disabled';
        throw disErr;
      }

      let supAgentDoc: any = null;
      if (supUidSnap && !supUidSnap.empty) {
        supAgentDoc = supUidSnap.docs.find((d: any) => d.data()?.tipo !== 'ia') || supUidSnap.docs[0];
      } else if (supEmailSnap && !supEmailSnap.empty) {
        supAgentDoc = supEmailSnap.docs.find((d: any) => d.data()?.tipo !== 'ia') || supEmailSnap.docs[0];
      }
      const supAgentData = supAgentDoc ? supAgentDoc.data() : null;
      if (supAgentData && supAgentData.tipo !== 'ia') {
        if (supAgentData.estado && supAgentData.estado !== 'activo') {
          const disErr: any = new Error('A conta de atendimento foi desativada, suspensa ou arquivada.');
          disErr.code = 'auth/user-disabled';
          throw disErr;
        }
        resolvedRole = 'suporte';
        resolvedTenant = String(supAgentData.tenant_id || resolvedTenant || 'global');
        if (!resolvedNome && supAgentData.nome && !String(supAgentData.nome).includes('@')) {
          resolvedNome = String(supAgentData.nome).trim();
        }

        // Reconcile stale support_agents.must_reset_password if user already completed password reset in users doc
        const userResetDone = Boolean(
          matchedUserData &&
            matchedUserData.mustChangePassword === false &&
            matchedUserData.requer_alteracao_senha === false &&
            matchedUserData.passwordLastChangedAt
        );
        const agentCredResetMs = supAgentData.credenciais_redefinidas_em
          ? new Date(supAgentData.credenciais_redefinidas_em).getTime() || 0
          : 0;
        const userPwdChangedMs =
          typeof matchedUserData?.passwordLastChangedAt?.toMillis === 'function'
            ? matchedUserData.passwordLastChangedAt.toMillis()
            : matchedUserData?.passwordLastChangedAt
            ? new Date(matchedUserData.passwordLastChangedAt).getTime() || 0
            : 0;
        const effectiveSupMustReset =
          Boolean(supAgentData.must_reset_password) &&
          (!userResetDone || (agentCredResetMs > 0 && agentCredResetMs > userPwdChangedMs));

        mustReset = mustReset || effectiveSupMustReset;

        if (!effectiveSupMustReset && supAgentData.must_reset_password && supAgentDoc?.ref) {
          supAgentDoc.ref
            .set({ must_reset_password: false, updated_at: new Date().toISOString() }, { merge: true })
            .catch(() => {});
        }
      } else if (assistData && assistData.activo !== false) {
        resolvedRole = 'suporte';
        resolvedTenant = Array.isArray(assistData.instituicoes) && assistData.instituicoes.length > 0
          ? String(assistData.instituicoes[0])
          : 'global';
        if (!resolvedNome && assistData.nome && !String(assistData.nome).includes('@')) {
          resolvedNome = String(assistData.nome).trim();
        }
      }
    }
  } catch (err: any) {
    if (err?.code === 'auth/user-disabled' || err?.code === 'auth/id-token-revoked') {
      throw err;
    }
  }

  if (isExplicitlyRevokedSuper && !isActiveSuperAdmin) {
    const revErr: any = new Error('O utilizador superadministrador foi revogado ou a titularidade foi transferida.');
    revErr.code = 'auth/superadmin-revoked';
    throw revErr;
  }

  const user: AuthenticatedUser = {
    uid,
    email,
    ...(resolvedNome ? { nome: resolvedNome } : {}),
    role: isActiveSuperAdmin ? 'super_admin' : resolvedRole || 'estudante',
    tenant_id: isActiveSuperAdmin ? 'super-admin' : resolvedTenant || 'default',
    must_reset_password: isActiveSuperAdmin ? false : mustReset,
  };

  if (authResolutionCache.size > 5000) {
    authResolutionCache.clear();
  }
  authResolutionCache.set(cacheKey, { user, cachedAt: Date.now() });
  return user;
}

/**
 * Resolve o utilizador a partir de um token Bearer de sessão (`st1.*`).
 * Lança erros com `code` (`auth/invalid-id-token`) para manter o contrato dos chamadores.
 */
export async function resolveBearerUser(token: string): Promise<AuthenticatedUser> {
  const session = token && token.startsWith('st1.') ? await getSession(token) : undefined;
  if (!session) {
    const err: any = new Error('Sessão inválida ou expirada.');
    err.code = 'auth/invalid-id-token';
    throw err;
  }
  return {
    uid: session.userId,
    email: session.email,
    ...(session.nome ? { nome: session.nome } : {}),
    role: session.role,
    tenant_id: session.tenantId,
    must_reset_password: Boolean(session.must_reset_password),
  };
}

/**
 * Middleware que verifica o token de sessão stateless (st1.*),
 * or Personal Mobile Access Token (syse_*) from Authorization Bearer / headers.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<any> {
  const authHeader = req.headers.authorization;
  let bearerToken = '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    bearerToken = authHeader.split('Bearer ')[1].trim();
  }

  const mobileTokenHeader = typeof req.headers['x-mobile-token'] === 'string'
    ? req.headers['x-mobile-token'].trim()
    : '';
  const candidateMobileToken = bearerToken.startsWith('syse_')
    ? bearerToken
    : mobileTokenHeader.startsWith('syse_')
      ? mobileTokenHeader
      : '';

  if (candidateMobileToken) {
    try {
      const { verifyUserAccessToken } = await import('../services/userAccessTokenService');
      const verified = await verifyUserAccessToken(candidateMobileToken);
      if (verified) {
        req.user = verified.user;
        enrichRequestContext({
          tenantId: req.user.tenant_id,
          userId: req.user.uid,
          role: req.user.role,
        });
        return next();
      }
      return res.status(401).json({
        code: 'invalid_mobile_token',
        message: 'Token de acesso mobile inválido, revogado ou expirado.',
        requestId: req.requestId,
      });
    } catch (error: any) {
      if (error?.code === 'auth/user-disabled') {
        return res.status(403).json({
          code: 'user_disabled',
          message: 'Esta conta foi desativada pelo administrador.',
          requestId: req.requestId,
        });
      }
      return res.status(401).json({
        code: 'invalid_mobile_token',
        message: 'Token de acesso mobile inválido ou expirado.',
        requestId: req.requestId,
      });
    }
  }

  if (bearerToken.startsWith('st1.')) {
    const session = await getSession(bearerToken);
    if (session) {
      req.user = {
        uid: session.userId,
        email: session.email,
        ...(session.nome ? { nome: session.nome } : {}),
        role: session.role,
        tenant_id: session.tenantId,
        must_reset_password: Boolean(session.must_reset_password),
      };
      enrichRequestContext({
        tenantId: req.user.tenant_id,
        userId: req.user.uid,
        role: req.user.role,
      });
      if (req.user.must_reset_password && !req.path.includes('/password/change') && !req.path.includes('/auth/session/logout')) {
        return res.status(403).json({
          code: 'must_reset_password',
          message: 'Redefinição de senha obrigatória no primeiro acesso antes de prosseguir.',
          requestId: req.requestId,
        });
      }
      return next();
    }
  }

  if (!bearerToken) {
    const sessionId = req.cookies?.sysedu_session_id || (req.headers['x-session-id'] as string);
    if (sessionId) {
      const session = await getSession(sessionId);
      if (session) {
        req.user = {
          uid: session.userId,
          email: session.email,
          ...(session.nome ? { nome: session.nome } : {}),
          role: session.role,
          tenant_id: session.tenantId,
          must_reset_password: Boolean(session.must_reset_password),
        };
        enrichRequestContext({
          tenantId: req.user.tenant_id,
          userId: req.user.uid,
          role: req.user.role,
        });
        if (req.user.must_reset_password && !req.path.includes('/password/change') && !req.path.includes('/auth/session/logout')) {
          return res.status(403).json({
            code: 'must_reset_password',
            message: 'Redefinição de senha obrigatória no primeiro acesso antes de prosseguir.',
            requestId: req.requestId,
          });
        }
        return next();
      }
    }

    return res.status(401).json({
      code: 'unauthorized',
      message: 'Acesso não autorizado. Sessão inválida ou token Bearer ausente.',
      requestId: req.requestId,
    });
  }

  try {
    req.user = await resolveBearerUser(bearerToken);
    enrichRequestContext({
      tenantId: req.user.tenant_id,
      userId: req.user.uid,
      role: req.user.role,
    });

    // If user has must_reset_password flag, block all routes except password change
    if (req.user.must_reset_password && !req.path.includes('/password/change') && !req.path.includes('/auth/session/logout')) {
      return res.status(403).json({
        code: 'must_reset_password',
        message: 'Redefinição de senha obrigatória no primeiro acesso antes de prosseguir.',
        requestId: req.requestId,
      });
    }

    next();
  } catch (error: any) {
    if (error?.code === 'auth/superadmin-revoked') {
      return res.status(403).json({
        code: 'superadmin_revoked',
        message: 'A conta de Superadministrador foi revogada ou transferida.',
        requestId: req.requestId,
      });
    }
    if (error?.code === 'auth/id-token-revoked') {
      return res.status(401).json({
        code: 'token_revoked',
        message: 'A sua sessão foi revogada. Faça login novamente.',
        requestId: req.requestId,
      });
    }
    if (error?.code === 'auth/user-disabled') {
      return res.status(403).json({
        code: 'user_disabled',
        message: 'Esta conta foi desativada pelo administrador.',
        requestId: req.requestId,
      });
    }
    return res.status(401).json({
      code: 'invalid_token',
      message: 'Token de autenticação inválido ou expirado.',
      requestId: req.requestId,
    });
  }
}

/**
 * Optional Auth middleware - verifies token if present, but does not reject if missing.
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<any> {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split('Bearer ')[1].trim() : '';
  const mobileTokenHeader = typeof req.headers['x-mobile-token'] === 'string' ? req.headers['x-mobile-token'].trim() : '';
  const candidateMobileToken = bearerToken.startsWith('syse_')
    ? bearerToken
    : mobileTokenHeader.startsWith('syse_')
      ? mobileTokenHeader
      : '';

  if (candidateMobileToken) {
    try {
      const { verifyUserAccessToken } = await import('../services/userAccessTokenService');
      const verified = await verifyUserAccessToken(candidateMobileToken);
      if (verified) {
        req.user = verified.user;
        enrichRequestContext({
          tenantId: req.user.tenant_id,
          userId: req.user.uid,
          role: req.user.role,
        });
        return next();
      }
    } catch {}
  }

  if (bearerToken.startsWith('st1.')) {
    const session = await getSession(bearerToken);
    if (session) {
      req.user = {
        uid: session.userId,
        email: session.email,
        ...(session.nome ? { nome: session.nome } : {}),
        role: (session.role as string) || 'estudante',
        tenant_id: (session.tenantId as string) || 'default',
        must_reset_password: Boolean(session.must_reset_password),
      };
      enrichRequestContext({
        tenantId: req.user.tenant_id,
        userId: req.user.uid,
        role: req.user.role,
      });
      return next();
    }
  }

  if (!bearerToken) {
    const sessionId = req.cookies?.sysedu_session_id || (req.headers['x-session-id'] as string);
    if (sessionId) {
      const session = await getSession(sessionId);
      if (session) {
        req.user = {
          uid: session.userId,
          email: session.email,
          ...(session.nome ? { nome: session.nome } : {}),
          role: (session.role as string) || 'estudante',
          tenant_id: (session.tenantId as string) || 'default',
          must_reset_password: Boolean(session.must_reset_password),
        };
        enrichRequestContext({
          tenantId: req.user.tenant_id,
          userId: req.user.uid,
          role: req.user.role,
        });
      }
    }
    return next();
  }

  try {
    req.user = await resolveBearerUser(bearerToken);
    enrichRequestContext({
      tenantId: req.user.tenant_id,
      userId: req.user.uid,
      role: req.user.role,
    });
  } catch {
    // Ignore invalid token on optional auth
  }
  next();
}

/**
 * Role-Based Access Control (RBAC) Guard
 */
export function requireRole(allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction): any => {
    if (!req.user) {
      return res.status(401).json({
        code: 'unauthorized',
        message: 'Usuário não autenticado.',
        requestId: req.requestId,
      });
    }

    const userRole = req.user.role;
    const isSuperAdmin = userRole === 'super_admin' || userRole === 'superadmin';

    if (isSuperAdmin || allowedRoles.includes(userRole)) {
      return next();
    }

    return res.status(403).json({
      code: 'forbidden',
      message: `Acesso negado. Esta operação exige privilégios de: ${allowedRoles.join(', ')}.`,
      requestId: req.requestId,
    });
  };
}

/**
 * Explicitly blocks support/assistant role from general tenant, billing, library, or admin endpoints.
 */
export function forbidAssistantRole(req: Request, res: Response, next: NextFunction): any {
  const role = req.user?.role;
  if (role === 'suporte' || role === 'assistente' || role === 'assistente_senior' || role === 'coordenador') {
    return res.status(403).json({
      code: 'assistant_forbidden',
      message: 'Acesso negado: o perfil de assistente não tem acesso a esta área do sistema.',
      requestId: req.requestId,
    });
  }
  return next();
}

/**
 * Multi-Tenant Isolation Guard
 */
export function requireSameTenant(getTargetTenantId: (req: Request) => string | undefined) {
  return (req: Request, res: Response, next: NextFunction): any => {
    if (!req.user) {
      return res.status(401).json({ code: 'unauthorized', message: 'Requer autenticação.' });
    }

    if (req.user.role === 'super_admin' || req.user.role === 'superadmin') {
      return next(); // Super Admin has global tenant access
    }

    const targetTenantId = getTargetTenantId(req);
    if (!targetTenantId || targetTenantId !== req.user.tenant_id) {
      return res.status(403).json({
        code: 'tenant_isolation_violation',
        message: 'Violação de isolamento multi-tenant: você não tem permissão para acessar recursos de outra instituição.',
        requestId: req.requestId,
      });
    }

    next();
  };
}
