/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Serviço de Tokens Pessoais de Acesso Mobile & Bootstrap Completo do Utilizador (SysEdu)
 * - Gera tokens de acesso individuais `syse_<id>.<segredo>` com hash SHA-256 armazenado no Firestore
 * - Autentica pedidos da aplicação mobile em tempo constante (`crypto.timingSafeEqual`)
 * - Agrega em segurança todos os dados reais do utilizador (escolas, dashboard, docentes, turmas,
 *   tipo de instituição, configurações da conta e da escola, notificações, entre outros)
 */

import crypto from 'crypto';
import { getFirestoreInstance, AuthenticatedUser } from '../middleware/auth';
import { getTenantSubscriptionState } from './subscriptionGuard';
import { DEFAULT_PLATFORM_EMAIL_IDENTIFIER, DEFAULT_PLATFORM_EMAIL_SERVER_ID, DEFAULT_PLATFORM_SENDER_EMAIL } from '../../src/shared/emailDefaults';

const TOKENS_COLLECTION = 'user_access_tokens';
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const lastUsedUpdateMap = new Map<string, number>();

export const DEFAULT_MOBILE_TOKEN_SCOPES = [
  'dashboard:read',
  'escolas:read',
  'docentes:read',
  'turmas:read',
  'estudantes:read',
  'instituicao:read',
  'configuracoes:rw',
  'notificacoes:rw',
  'academico:rw',
  'sync:full',
];

export interface UserAccessTokenRecord {
  id: string;
  user_id: string;
  user_email: string;
  user_nome: string;
  tenant_id: string;
  role: string;
  escola_id?: string | null;
  tipo_instituicao?: string | null;
  source?: 'manual' | 'mobile_session';
  platform?: string | null;
  token_hash: string;
  token_prefix: string;
  token_hint: string;
  scopes: string[];
  ativo: boolean;
  revoked: boolean;
  expires_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  last_used_at?: string | null;
  revoked_at?: string | null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeCompareHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return crypto.timingSafeEqual(bufA, bufB);
}

function stripSensitiveUserFields(raw: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!raw) return null;
  const {
    password: _p,
    passwordHash: _ph,
    senha: _s,
    salt: _sa,
    token_hash: _th,
    ...safe
  } = raw;
  return safe;
}

export function isMobileAccessTokenFormat(token: string): boolean {
  return typeof token === 'string' && /^syse_[a-f0-9]{16}\.[a-f0-9]{32,}$/i.test(token.trim());
}

async function resolveTargetUserProfile(params: {
  userId?: string;
  email?: string;
  fallbackNome?: string;
  fallbackRole?: string;
  fallbackTenantId?: string;
  fallbackEscolaId?: string | null;
}): Promise<{
  userId: string;
  email: string;
  nome: string;
  role: string;
  tenantId: string;
  escolaId: string | null;
  docRefs: Array<{ collection: string; id: string }>;
  userData: Record<string, any> | null;
}> {
  const db = getFirestoreInstance();
  const cleanUid = (params.userId || '').trim();
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const docRefs: Array<{ collection: string; id: string }> = [];
  let userData: Record<string, any> | null = null;

  if (cleanUid) {
    const byDoc = await db.collection('users').doc(cleanUid).get().catch(() => null);
    if (byDoc?.exists) {
      userData = { ...(byDoc.data() || {}), id: byDoc.id };
      docRefs.push({ collection: 'users', id: byDoc.id });
    }
    if (!userData) {
      const byUid = await db.collection('users').where('uid', '==', cleanUid).limit(3).get().catch(() => null);
      if (byUid && !byUid.empty) {
        const activeDoc = byUid.docs.find((d: any) => d.data()?.ativo !== false) || byUid.docs[0];
        userData = { ...(activeDoc.data() || {}), id: activeDoc.id };
        byUid.docs.forEach((d: any) => docRefs.push({ collection: 'users', id: d.id }));
      }
    }
  }

  if (cleanEmail) {
    const byEmail = await db.collection('users').where('email', '==', cleanEmail).limit(5).get().catch(() => null);
    if (byEmail && !byEmail.empty) {
      for (const d of byEmail.docs) {
        if (!docRefs.some((r) => r.collection === 'users' && r.id === d.id)) {
          docRefs.push({ collection: 'users', id: d.id });
        }
      }
      if (!userData) {
        const activeDoc = byEmail.docs.find((d: any) => d.data()?.ativo !== false) || byEmail.docs[0];
        userData = { ...(activeDoc.data() || {}), id: activeDoc.id };
      }
    }
  }

  // Verificar super_admins ou support_agents caso não esteja apenas em users
  if (!userData && cleanEmail) {
    const supAdminSnap = await db.collection('super_admins').where('email', '==', cleanEmail).limit(1).get().catch(() => null);
    if (supAdminSnap && !supAdminSnap.empty) {
      const d = supAdminSnap.docs[0];
      userData = { ...(d.data() || {}), id: d.id, role: 'super_admin', tipo: 'super_admin', tenant_id: 'super-admin' };
      docRefs.push({ collection: 'super_admins', id: d.id });
    }
  }

  if (!userData && (cleanUid || cleanEmail)) {
    const supAgentSnap = cleanEmail
      ? await db.collection('support_agents').where('email', '==', cleanEmail).limit(2).get().catch(() => null)
      : await db.collection('support_agents').where('uid', '==', cleanUid).limit(2).get().catch(() => null);
    if (supAgentSnap && !supAgentSnap.empty) {
      const d = supAgentSnap.docs.find((x: any) => x.data()?.tipo !== 'ia') || supAgentSnap.docs[0];
      userData = { ...(d.data() || {}), id: d.id, role: 'suporte', tipo: 'suporte' };
      docRefs.push({ collection: 'support_agents', id: d.id });
    }
  }

  const resolvedUid = String(userData?.uid || userData?.id || cleanUid || cleanEmail || crypto.randomUUID());
  const resolvedEmail = String(userData?.email || cleanEmail || '').trim().toLowerCase();
  const resolvedNome = String(userData?.nome || userData?.name || params.fallbackNome || resolvedEmail || 'Utilizador SysEdu').trim();
  const resolvedRole = String(userData?.tipo || userData?.role || params.fallbackRole || 'estudante').trim();
  const resolvedTenantId = String(userData?.tenant_id || userData?.tenantId || params.fallbackTenantId || 'default').trim();
  const resolvedEscolaId = (userData?.escola_id || params.fallbackEscolaId || null) as string | null;

  return {
    userId: resolvedUid,
    email: resolvedEmail,
    nome: resolvedNome,
    role: resolvedRole,
    tenantId: resolvedTenantId,
    escolaId: resolvedEscolaId,
    docRefs,
    userData,
  };
}

export async function listActiveUserTokens(userId: string, email?: string): Promise<UserAccessTokenRecord[]> {
  const db = getFirestoreInstance();
  const found = new Map<string, UserAccessTokenRecord>();

  if (userId) {
    const byUid = await db.collection(TOKENS_COLLECTION).where('user_id', '==', userId).limit(20).get().catch(() => null);
    byUid?.docs?.forEach((d: any) => {
      found.set(d.id, { ...(d.data() as UserAccessTokenRecord), id: d.id });
    });
  }
  if (email) {
    const byEmail = await db.collection(TOKENS_COLLECTION).where('user_email', '==', email.trim().toLowerCase()).limit(20).get().catch(() => null);
    byEmail?.docs?.forEach((d: any) => {
      found.set(d.id, { ...(d.data() as UserAccessTokenRecord), id: d.id });
    });
  }

  return Array.from(found.values()).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

export async function generateUserAccessToken(params: {
  userId?: string;
  email?: string;
  nome?: string;
  role?: string;
  tenantId?: string;
  escolaId?: string | null;
  createdBy: string;
  replaceExisting?: boolean;
  expiresInDays?: number | null;
  source?: 'manual' | 'mobile_session';
  platform?: string | null;
}): Promise<{
  token: string;
  tokenId: string;
  tokenHint: string;
  record: Omit<UserAccessTokenRecord, 'token_hash'>;
}> {
  const db = getFirestoreInstance();
  const profile = await resolveTargetUserProfile({
    userId: params.userId,
    email: params.email,
    fallbackNome: params.nome,
    fallbackRole: params.role,
    fallbackTenantId: params.tenantId,
    fallbackEscolaId: params.escolaId,
  });

  const nowIso = new Date().toISOString();

  if (params.replaceExisting !== false) {
    const existing = await listActiveUserTokens(profile.userId, profile.email);
    for (const old of existing) {
      if (old.ativo !== false && !old.revoked) {
        await db.collection(TOKENS_COLLECTION).doc(old.id).update({
          ativo: false,
          revoked: true,
          revoked_at: nowIso,
          updated_at: nowIso,
        }).catch(() => {});
      }
    }
  }

  let tipoInstituicao: string | null = null;
  if (profile.tenantId && profile.tenantId !== 'super-admin' && profile.tenantId !== 'default') {
    const tSnap = await db.collection('tenants').doc(profile.tenantId).get().catch(() => null);
    if (tSnap?.exists) {
      const tData = tSnap.data() || {};
      tipoInstituicao = String(tData.tipoInstituicao || tData.tipo_instituicao || '') || null;
    }
  }

  const tokenId = crypto.randomBytes(8).toString('hex');
  const secret = crypto.randomBytes(24).toString('hex');
  const rawToken = `syse_${tokenId}.${secret}`;
  const tokenHash = sha256Hex(rawToken);
  const tokenHint = `syse_${tokenId.slice(0, 4)}...${secret.slice(-4)}`;
  const expiresAt =
    typeof params.expiresInDays === 'number' && params.expiresInDays > 0
      ? new Date(Date.now() + params.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const fullRecord: UserAccessTokenRecord = {
    id: tokenId,
    user_id: profile.userId,
    user_email: profile.email,
    user_nome: profile.nome,
    tenant_id: profile.tenantId,
    role: profile.role,
    escola_id: profile.escolaId,
    tipo_instituicao: tipoInstituicao,
    source: params.source || 'manual',
    platform: params.platform || null,
    token_hash: tokenHash,
    token_prefix: 'syse_',
    token_hint: tokenHint,
    scopes: DEFAULT_MOBILE_TOKEN_SCOPES,
    ativo: true,
    revoked: false,
    expires_at: expiresAt,
    created_by: params.createdBy,
    created_at: nowIso,
    updated_at: nowIso,
    last_used_at: null,
  };

  await db.collection(TOKENS_COLLECTION).doc(tokenId).set(fullRecord);

  for (const ref of profile.docRefs) {
    await db.collection(ref.collection).doc(ref.id).set(
      {
        mobile_token_id: tokenId,
        mobile_token_hint: tokenHint,
        mobile_token_active: true,
        mobile_token_created_at: nowIso,
        updated_at: nowIso,
      },
      { merge: true }
    ).catch(() => {});
  }

  const { token_hash: _omitted, ...publicRecord } = fullRecord;
  return {
    token: rawToken,
    tokenId,
    tokenHint,
    record: publicRecord,
  };
}

/**
 * Gera automaticamente e entrega um token mobile válido (`syse_...`) numa sessão mobile autenticada.
 * Roda apenas tokens anteriores de sessão automática (`source === 'mobile_session'`), preservando tokens manuais/QR.
 */
export async function issueMobileSessionAccessToken(params: {
  userId?: string;
  email?: string;
  nome?: string;
  role?: string;
  tenantId?: string;
  escolaId?: string | null;
  platform?: string | null;
}): Promise<{
  created: boolean;
  token: string;
  tokenId: string;
  tokenHint: string;
  record: Omit<UserAccessTokenRecord, 'token_hash'>;
}> {
  const db = getFirestoreInstance();
  const profile = await resolveTargetUserProfile({
    userId: params.userId,
    email: params.email,
    fallbackNome: params.nome,
    fallbackRole: params.role,
    fallbackTenantId: params.tenantId,
    fallbackEscolaId: params.escolaId,
  });

  const existing = await listActiveUserTokens(profile.userId, profile.email);
  const nowIso = new Date().toISOString();
  for (const old of existing) {
    if (old.source === 'mobile_session' && old.ativo !== false && !old.revoked) {
      await db.collection(TOKENS_COLLECTION).doc(old.id).update({
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      }).catch(() => {});
    }
  }

  const generated = await generateUserAccessToken({
    userId: profile.userId,
    email: profile.email,
    nome: profile.nome,
    role: profile.role,
    tenantId: profile.tenantId,
    escolaId: profile.escolaId,
    createdBy: profile.userId,
    replaceExisting: false,
    expiresInDays: 90,
    source: 'mobile_session',
    platform: params.platform || 'android',
  });

  return {
    created: true,
    ...generated,
  };
}

export async function ensureUserAccessTokenForUser(params: {
  userId?: string;
  email?: string;
  nome?: string;
  role?: string;
  tenantId?: string;
  escolaId?: string | null;
  createdBy: string;
}): Promise<{
  created: boolean;
  token?: string;
  tokenId: string;
  tokenHint: string;
  record: Omit<UserAccessTokenRecord, 'token_hash'>;
}> {
  const profile = await resolveTargetUserProfile({
    userId: params.userId,
    email: params.email,
    fallbackNome: params.nome,
    fallbackRole: params.role,
    fallbackTenantId: params.tenantId,
    fallbackEscolaId: params.escolaId,
  });
  const existing = await listActiveUserTokens(profile.userId, profile.email);
  const active = existing.find(
    (t) => t.ativo !== false && !t.revoked && (!t.expires_at || new Date(t.expires_at).getTime() > Date.now())
  );

  if (active) {
    const { token_hash: _omitted, ...publicRecord } = active;
    return {
      created: false,
      tokenId: active.id,
      tokenHint: active.token_hint,
      record: publicRecord,
    };
  }

  const generated = await generateUserAccessToken({
    ...params,
    userId: profile.userId,
    email: profile.email,
    nome: profile.nome,
    role: profile.role,
    tenantId: profile.tenantId,
    escolaId: profile.escolaId,
    replaceExisting: false,
    source: 'manual',
  });

  return {
    created: true,
    ...generated,
  };
}

export async function provisionMissingTokensForScope(params: {
  tenantId?: string | null;
  createdBy: string;
}): Promise<{
  totalScanned: number;
  alreadyActive: number;
  newlyCreated: number;
  results: Array<{
    userId: string;
    nome: string;
    email: string;
    role: string;
    tenantId: string;
    tokenId: string;
    tokenHint: string;
    token?: string;
    created: boolean;
  }>;
}> {
  const db = getFirestoreInstance();
  const snap = params.tenantId && params.tenantId !== 'super-admin' && params.tenantId !== 'global'
    ? await db.collection('users').where('tenant_id', '==', params.tenantId).limit(500).get()
    : await db.collection('users').limit(500).get();

  let alreadyActive = 0;
  let newlyCreated = 0;
  const results: Array<{
    userId: string;
    nome: string;
    email: string;
    role: string;
    tenantId: string;
    tokenId: string;
    tokenHint: string;
    token?: string;
    created: boolean;
  }> = [];

  for (const d of snap.docs) {
    const u = d.data() || {};
    if (u.ativo === false) continue;
    const ensured = await ensureUserAccessTokenForUser({
      userId: u.uid || d.id,
      email: u.email,
      nome: u.nome,
      role: u.tipo || u.role,
      tenantId: u.tenant_id || params.tenantId || 'default',
      escolaId: u.escola_id || null,
      createdBy: params.createdBy,
    });
    if (ensured.created) newlyCreated += 1;
    else alreadyActive += 1;

    results.push({
      userId: String(u.uid || d.id),
      nome: String(u.nome || u.email || 'Utilizador'),
      email: String(u.email || ''),
      role: String(u.tipo || u.role || 'estudante'),
      tenantId: String(u.tenant_id || params.tenantId || 'default'),
      tokenId: ensured.tokenId,
      tokenHint: ensured.tokenHint,
      ...(ensured.token ? { token: ensured.token } : {}),
      created: ensured.created,
    });
  }

  return {
    totalScanned: results.length,
    alreadyActive,
    newlyCreated,
    results,
  };
}

export async function revokeUserAccessToken(params: {
  tokenId?: string;
  userId?: string;
  email?: string;
}): Promise<{ revokedCount: number }> {
  const db = getFirestoreInstance();
  const nowIso = new Date().toISOString();
  let revokedCount = 0;

  if (params.tokenId) {
    const snap = await db.collection(TOKENS_COLLECTION).doc(params.tokenId).get().catch(() => null);
    if (snap?.exists) {
      const data = snap.data() as UserAccessTokenRecord;
      await db.collection(TOKENS_COLLECTION).doc(params.tokenId).update({
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      });
      revokedCount += 1;
      const profile = await resolveTargetUserProfile({ userId: data.user_id, email: data.user_email });
      for (const ref of profile.docRefs) {
        await db.collection(ref.collection).doc(ref.id).set(
          { mobile_token_active: false, updated_at: nowIso },
          { merge: true }
        ).catch(() => {});
      }
    }
    return { revokedCount };
  }

  const existing = await listActiveUserTokens(params.userId || '', params.email);
  for (const t of existing) {
    if (t.ativo !== false && !t.revoked) {
      await db.collection(TOKENS_COLLECTION).doc(t.id).update({
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      }).catch(() => {});
      revokedCount += 1;
    }
  }

  const profile = await resolveTargetUserProfile({ userId: params.userId, email: params.email });
  for (const ref of profile.docRefs) {
    await db.collection(ref.collection).doc(ref.id).set(
      { mobile_token_active: false, updated_at: nowIso },
      { merge: true }
    ).catch(() => {});
  }

  return { revokedCount };
}

export async function verifyUserAccessToken(rawToken: string): Promise<{
  user: AuthenticatedUser;
  tokenRecord: Omit<UserAccessTokenRecord, 'token_hash'>;
  escolaId: string | null;
} | null> {
  const trimmed = (rawToken || '').trim();
  if (!isMobileAccessTokenFormat(trimmed)) return null;

  const dotIdx = trimmed.indexOf('.');
  const tokenId = trimmed.slice('syse_'.length, dotIdx);
  if (!tokenId) return null;

  const db = getFirestoreInstance();
  const snap = await db.collection(TOKENS_COLLECTION).doc(tokenId).get().catch(() => null);
  if (!snap?.exists) return null;

  const data = snap.data() as UserAccessTokenRecord;
  if (data.ativo === false || data.revoked === true) return null;
  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return null;

  const presentedHash = sha256Hex(trimmed);
  if (!safeCompareHex(presentedHash, data.token_hash)) return null;

  // Verifica se o utilizador continua ativo e obtém role/tenant atualizados do Firestore
  const profile = await resolveTargetUserProfile({
    userId: data.user_id,
    email: data.user_email,
    fallbackNome: data.user_nome,
    fallbackRole: data.role,
    fallbackTenantId: data.tenant_id,
    fallbackEscolaId: data.escola_id,
  });

  if (profile.userData && profile.userData.ativo === false) {
    const disErr: any = new Error('Esta conta de utilizador foi desativada.');
    disErr.code = 'auth/user-disabled';
    throw disErr;
  }

  const nowMs = Date.now();
  const lastTouch = lastUsedUpdateMap.get(tokenId) || 0;
  if (nowMs - lastTouch > LAST_USED_THROTTLE_MS) {
    lastUsedUpdateMap.set(tokenId, nowMs);
    if (lastUsedUpdateMap.size > 2000) lastUsedUpdateMap.clear();
    void db.collection(TOKENS_COLLECTION).doc(tokenId).update({
      last_used_at: new Date(nowMs).toISOString(),
    }).catch(() => {});
  }

  const { token_hash: _omitted, ...publicToken } = data;
  const authUser: AuthenticatedUser = {
    uid: profile.userId,
    email: profile.email,
    nome: profile.nome,
    role: profile.role || data.role,
    tenant_id: profile.tenantId || data.tenant_id,
    must_reset_password: Boolean(profile.userData?.mustChangePassword || profile.userData?.requer_alteracao_senha),
  };

  return {
    user: authUser,
    tokenRecord: publicToken,
    escolaId: profile.escolaId,
  };
}

/**
 * Monta o pacote completo e real de dados do utilizador logado para a aplicação mobile.
 * Respeita rigorosamente o isolamento de tenant, escola e perfil (RBAC).
 */
export async function buildMobileUserBootstrapPayload(caller: AuthenticatedUser) {
  const db = getFirestoreInstance();
  const isSuperAdmin = caller.role === 'super_admin' || caller.role === 'superadmin';
  const tenantId = caller.tenant_id;

  const profile = await resolveTargetUserProfile({
    userId: caller.uid,
    email: caller.email,
    fallbackNome: caller.nome,
    fallbackRole: caller.role,
    fallbackTenantId: caller.tenant_id,
  });

  const safeQueryDocs = async (colName: string, field: string, value: string, maxDocs = 250) => {
    try {
      const snap = await db.collection(colName).where(field, '==', value).limit(maxDocs).get();
      return snap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
    } catch {
      return [] as Array<Record<string, any>>;
    }
  };

  const settingsSnap = await db.collection('system_config').doc('platform_settings').get().catch(() => null);
  const platformCurrency = settingsSnap?.exists ? String(settingsSnap.data()?.currency || 'MZN') : 'MZN';

  // Notificações dirigidas ao utilizador ou à instituição
  const [notifByUid, notifByEmail, notifByTenant, notifAll] = await Promise.all([
    caller.uid ? safeQueryDocs('notificacoes', 'destinatario_id', caller.uid, 80) : Promise.resolve([]),
    caller.email ? safeQueryDocs('notificacoes', 'destinatario_email', caller.email.toLowerCase(), 80) : Promise.resolve([]),
    tenantId && tenantId !== 'default' ? safeQueryDocs('notificacoes', 'destinatario_id', tenantId, 80) : Promise.resolve([]),
    safeQueryDocs('notificacoes', 'destinatario_id', 'todos', 40),
  ]);

  const notifMap = new Map<string, any>();
  [...notifByUid, ...notifByEmail, ...notifByTenant, ...notifAll].forEach((n) => {
    notifMap.set(n.id, n);
  });
  const notificacoes = Array.from(notifMap.values()).sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );

  const safeUser = stripSensitiveUserFields({
    id: profile.userId,
    uid: profile.userId,
    email: profile.email,
    nome: profile.nome,
    role: caller.role,
    tipo: caller.role,
    tenant_id: tenantId,
    escola_id: profile.escolaId,
    ...(profile.userData || {}),
  });

  if (isSuperAdmin || caller.role === 'suporte') {
    const [tenantsSnap, escolasSnap, planosSnap, globalSmtpSnap] = await Promise.all([
      db.collection('tenants').limit(200).get().catch(() => ({ docs: [] })),
      db.collection('escolas').limit(250).get().catch(() => ({ docs: [] })),
      db.collection('planos').limit(50).get().catch(() => ({ docs: [] })),
      db.collection('smtp_configs').doc('system_global').get().catch(() => null),
    ]);

    const tenants = tenantsSnap.docs
      .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
      .filter((t: any) => t.sandbox !== true);
    const escolas = escolasSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
    const planos = planosSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
    const smtpData = globalSmtpSnap?.exists ? globalSmtpSnap.data() : null;

    return {
      ok: true,
      syncedAt: new Date().toISOString(),
      user: safeUser,
      instituicao: {
        id: 'super-admin',
        nome: 'SysEdu Plataforma Global',
        tipoInstituicao: 'plataforma_global',
        moeda: platformCurrency,
        expired: false,
      },
      dashboard: {
        totalInstituicoes: tenants.length,
        instituicoesAtivas: tenants.filter((t: any) => t.status === 'ativo').length,
        totalEscolas: escolas.length,
        totalPlanos: planos.length,
        notificacoesNaoLidas: notificacoes.filter((n) => !n.lido).length,
        moeda: platformCurrency,
        tipoInstituicao: 'plataforma_global',
      },
      tenants,
      escolas,
      planos,
      docentes: [],
      turmas: [],
      estudantes: [],
      disciplinas: [],
      classes_escolares: [],
      cursos: [],
      cadeiras: [],
      inscricoes_cadeiras: [],
      salas: [],
      calendario: [],
      feriados: [],
      exames_agendamentos: [],
      planoAulas: [],
      atividades: [],
      pautas: [],
      assiduidade_logs: [],
      livros: [],
      faturas_estudantes: [],
      configuracoes: {
        conta: {
          idioma: profile.userData?.idioma || 'pt',
          tema: profile.userData?.tema || 'system',
          mobile_token_id: profile.userData?.mobile_token_id || null,
          mobile_token_hint: profile.userData?.mobile_token_hint || null,
          mobile_token_active: Boolean(profile.userData?.mobile_token_active),
        },
        sistema: {
          moeda: platformCurrency,
          email_server: smtpData?.host || DEFAULT_PLATFORM_EMAIL_SERVER_ID,
          email_identifier: smtpData?.sender_name || DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
          email_sender: smtpData?.sender_email || DEFAULT_PLATFORM_SENDER_EMAIL,
        },
      },
      notificacoes,
    };
  }

  // Utilizador de Instituição / Tenant
  const [
    tenantSnap,
    subState,
    configDocs,
    escolasRaw,
    docentesRaw,
    turmasRaw,
    estudantesRaw,
    disciplinasRaw,
    classesEscolaresRaw,
    cursosRaw,
    cadeirasRaw,
    inscricoesRaw,
    salasRaw,
    calendarioRaw,
    feriadosRaw,
    examesRaw,
    planoAulasRaw,
    atividadesRaw,
    pautasRaw,
    assiduidadeRaw,
    livrosRaw,
    faturasRaw,
    tenantSmtpRaw,
  ] = await Promise.all([
    db.collection('tenants').doc(tenantId).get().catch(() => null),
    getTenantSubscriptionState(tenantId),
    safeQueryDocs('configuracoes', 'tenant_id', tenantId, 20),
    safeQueryDocs('escolas', 'tenant_id', tenantId, 100),
    safeQueryDocs('docentes', 'tenant_id', tenantId, 300),
    safeQueryDocs('turmas', 'tenant_id', tenantId, 200),
    safeQueryDocs('estudantes', 'tenant_id', tenantId, 400),
    safeQueryDocs('classes', 'tenant_id', tenantId, 200),
    safeQueryDocs('classes_escolares', 'tenant_id', tenantId, 100),
    safeQueryDocs('cursos', 'tenant_id', tenantId, 100),
    safeQueryDocs('cadeiras', 'tenant_id', tenantId, 250),
    safeQueryDocs('inscricoes_cadeiras', 'tenant_id', tenantId, 400),
    safeQueryDocs('salas', 'tenant_id', tenantId, 150),
    safeQueryDocs('calendario', 'tenant_id', tenantId, 300),
    safeQueryDocs('feriados', 'tenant_id', tenantId, 100),
    safeQueryDocs('exames_agendamentos', 'tenant_id', tenantId, 200),
    safeQueryDocs('planoAulas', 'tenantId', tenantId, 250),
    safeQueryDocs('atividades', 'tenant_id', tenantId, 200),
    safeQueryDocs('pautas', 'tenant_id', tenantId, 400),
    safeQueryDocs('assiduidade_logs', 'tenant_id', tenantId, 300),
    safeQueryDocs('livros', 'tenant_id', tenantId, 200),
    safeQueryDocs('faturas_estudantes', 'tenant_id', tenantId, 300),
    safeQueryDocs('smtp_configs', 'tenant_id', tenantId, 5),
  ]);

  const tenantData = tenantSnap?.exists ? { id: tenantSnap.id, ...(tenantSnap.data() || {}) } : null;
  const tenantConfig = configDocs[0] || null;
  const tipoInstituicao = String(
    tenantData?.tipoInstituicao || tenantData?.tipo_instituicao || tenantConfig?.tipoInstituicao || 'escola_geral'
  );

  // Escopo opcional por escola quando não for admin/director
  const userEscolaId = profile.escolaId;
  const isInstitutionWide = ['admin', 'tenant_admin', 'director', 'finance'].includes(caller.role);

  const escolas = !isInstitutionWide && userEscolaId
    ? escolasRaw.filter((e) => e.id === userEscolaId)
    : escolasRaw;

  const turmas = !isInstitutionWide && userEscolaId
    ? turmasRaw.filter((t) => !t.escola_id || t.escola_id === userEscolaId)
    : turmasRaw;

  const docentes = !isInstitutionWide && userEscolaId
    ? docentesRaw.filter((d) => !d.escola_id || d.escola_id === userEscolaId)
    : docentesRaw;

  let estudantes = estudantesRaw;
  if (caller.role === 'estudante') {
    estudantes = estudantesRaw.filter(
      (s) => s.user_id === caller.uid || String(s.email || '').toLowerCase() === caller.email
    );
  } else if (caller.role === 'pai') {
    estudantes = estudantesRaw.filter(
      (s) => s.pai_id === caller.uid || String(s.encarregado_email || '').toLowerCase() === caller.email
    );
  } else if (!isInstitutionWide && userEscolaId) {
    estudantes = estudantesRaw.filter((s) => !s.escola_id || s.escola_id === userEscolaId);
  }

  const allowedStudentIds = new Set(estudantes.map((s) => s.id));
  const pautas =
    caller.role === 'estudante' || caller.role === 'pai'
      ? pautasRaw.filter((p) => allowedStudentIds.has(p.estudante_id))
      : pautasRaw;
  const faturas =
    caller.role === 'estudante' || caller.role === 'pai'
      ? faturasRaw.filter((f) => allowedStudentIds.has(f.estudante_id))
      : faturasRaw;
  const assiduidade =
    caller.role === 'estudante' || caller.role === 'pai'
      ? assiduidadeRaw.filter((a) => !a.estudante_id || allowedStudentIds.has(a.estudante_id))
      : assiduidadeRaw;

  const planoAulas = planoAulasRaw.map((p) => ({ ...p, tenant_id: p.tenant_id || p.tenantId || tenantId }));
  const moedaEfetiva = String(tenantConfig?.moeda || platformCurrency || 'MZN');
  const activeSmtp = tenantSmtpRaw.find((s) => s.status === 'ativo');

  let planoObj: Record<string, any> | null = null;
  if (tenantData?.plano_id) {
    const pSnap = await db.collection('planos').doc(String(tenantData.plano_id)).get().catch(() => null);
    if (pSnap?.exists) {
      planoObj = { id: pSnap.id, ...(pSnap.data() || {}) };
    }
  }

  const receitaPaga = faturas
    .filter((f) => f.status === 'pago')
    .reduce((acc, f) => acc + Number(f.valor || 0), 0);

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    user: safeUser,
    instituicao: {
      id: tenantId,
      nome: tenantData?.nome || 'Instituição',
      slug: tenantData?.slug || tenantId,
      tipoInstituicao,
      plano_id: tenantData?.plano_id || null,
      plano_nome: planoObj?.nome || null,
      plano: planoObj,
      status: tenantData?.status || 'ativo',
      data_expiracao: subState.expiryDate || tenantData?.data_expiracao || null,
      expired: subState.expired,
      moeda: moedaEfetiva,
    },
    dashboard: {
      totalEscolas: escolas.length,
      totalDocentes: docentes.length,
      totalTurmas: turmas.length,
      totalEstudantes: estudantes.length,
      totalDisciplinas: disciplinasRaw.length,
      totalCursos: cursosRaw.length,
      atividadesPendentes: atividadesRaw.filter((a) => a.status !== 'concluida').length,
      notificacoesNaoLidas: notificacoes.filter((n) => !n.lido).length,
      receitaPaga,
      moeda: moedaEfetiva,
      tipoInstituicao,
      subscriptionExpired: subState.expired,
    },
    escolas,
    docentes,
    turmas,
    estudantes,
    disciplinas: disciplinasRaw,
    classes_escolares: classesEscolaresRaw,
    cursos: cursosRaw,
    cadeiras: cadeirasRaw,
    inscricoes_cadeiras: inscricoesRaw,
    salas: salasRaw,
    calendario: calendarioRaw,
    feriados: feriadosRaw,
    exames_agendamentos: examesRaw,
    planoAulas,
    atividades: atividadesRaw,
    pautas,
    assiduidade_logs: assiduidade,
    livros: livrosRaw,
    faturas_estudantes: faturas,
    configuracoes: {
      instituicao: tenantConfig || { tenant_id: tenantId, moeda: moedaEfetiva },
      conta: {
        idioma: profile.userData?.idioma || 'pt',
        tema: profile.userData?.tema || 'system',
        notificacoes_email: profile.userData?.notificacoes_email !== false,
        notificacoes_push: profile.userData?.notificacoes_push !== false,
        mobile_token_id: profile.userData?.mobile_token_id || null,
        mobile_token_hint: profile.userData?.mobile_token_hint || null,
        mobile_token_active: Boolean(profile.userData?.mobile_token_active),
        mobile_token_created_at: profile.userData?.mobile_token_created_at || null,
      },
      email_server: {
        server: activeSmtp?.host || DEFAULT_PLATFORM_EMAIL_SERVER_ID,
        identifier: activeSmtp?.sender_name || DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
        sender_email: activeSmtp?.sender_email || DEFAULT_PLATFORM_SENDER_EMAIL,
      },
    },
    notificacoes,
  };
}
