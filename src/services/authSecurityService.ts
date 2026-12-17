import { db } from '../lib/db';
import { auth } from '../lib/session';
import {
  doc,
  getDoc,
  setDoc,
  collection,
  query,
  where,
  getDocs,
  deleteField,
} from '../lib/db';
import { getAuthHeaders, storeSession } from '../lib/session';

export interface PasswordPolicy {
  minLength: number;
  maxLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumbers: boolean;
  requireSymbols: boolean;
  maxHistoryRetained: number;
}

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minLength: 8,
  maxLength: 64,
  requireUppercase: true,
  requireLowercase: true,
  requireNumbers: true,
  requireSymbols: true,
  maxHistoryRetained: 5,
};

/**
 * Validates whether a password satisfies the strict cybersecurity complexity policy
 */
export function validatePasswordComplexity(
  password: string,
  policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY
): { valid: boolean; reason?: string } {
  if (!password || password.length < policy.minLength) {
    return { valid: false, reason: `A senha deve ter no mínimo ${policy.minLength} caracteres.` };
  }
  if (password.length > policy.maxLength) {
    return { valid: false, reason: `A senha deve ter no máximo ${policy.maxLength} caracteres.` };
  }
  if (policy.requireUppercase && !/[A-Z]/.test(password)) {
    return { valid: false, reason: 'A senha deve conter ao menos uma letra maiúscula (A-Z).' };
  }
  if (policy.requireLowercase && !/[a-z]/.test(password)) {
    return { valid: false, reason: 'A senha deve conter ao menos uma letra minúscula (a-z).' };
  }
  if (policy.requireNumbers && !/[0-9]/.test(password)) {
    return { valid: false, reason: 'A senha deve conter ao menos um número (0-9).' };
  }
  if (policy.requireSymbols && !/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/.test(password)) {
    return { valid: false, reason: 'A senha deve conter ao menos um caractere especial (!@#$%^&*...).' };
  }
  return { valid: true };
}

// ============================================================================
// RBAC ROLE HIERARCHY & PERMISSION MATRIX
// ============================================================================

export const ROLE_HIERARCHY: Record<string, number> = {
  super_admin: 100,
  superadmin: 100,
  admin: 80,
  tenant_admin: 80,
  administrador: 80,
  director: 60,
  diretor: 60,
  secretario: 40,
  secretaria: 40,
  financeiro: 40,
  finance: 40,
  docente: 40,
  professor: 40,
  suporte: 30,
  motorista: 20,
  seguranca: 20,
  estudante: 20,
  aluno: 20,
  pai: 20,
  encarregado: 20,
  user: 10,
};

export function getRoleLevel(role?: string): number {
  if (!role) return 10;
  const clean = role.toLowerCase().trim();
  return ROLE_HIERARCHY[clean] ?? 20;
}

/**
 * Validates whether the caller has the access level to change target user's password.
 * Rules:
 * 1. Self-service: Any user with access can change their own password.
 * 2. Super Admin: Can manage any user's password across all tenants.
 * 3. Tenant Admin: Can ONLY change passwords of users in their SAME tenant who are strictly BELOW their role level.
 * 4. Regular users (Docentes, Estudantes, Pais): Can ONLY change their own password.
 */
export function canManageUserPassword(
  caller: { role?: string; tenant_id?: string; uid?: string; email?: string },
  target: { role?: string; tenant_id?: string; uid?: string; email?: string }
): boolean {
  // 1. Self-service
  if (caller.uid && target.uid && caller.uid === target.uid) return true;
  if (
    caller.email &&
    target.email &&
    caller.email.toLowerCase().trim() === target.email.toLowerCase().trim()
  ) {
    return true;
  }

  const callerRole = caller.role?.toLowerCase() || '';
  const callerLevel = getRoleLevel(caller.role);
  const targetLevel = getRoleLevel(target.role);

  // 2. Super Admin: unrestricted across all tenants
  if (
    callerLevel >= 100 ||
    callerRole === 'super_admin'
  ) {
    return true;
  }

  // 3. Tenant Isolation
  const callerTenant = caller.tenant_id || '';
  const targetTenant = target.tenant_id || '';
  if (!callerTenant || !targetTenant || callerTenant !== targetTenant) {
    return false;
  }

  // 4. Hierarchical rule: caller level must be at least 60 (Director or Tenant Admin) AND strictly higher than target
  if (callerLevel >= 60 && callerLevel > targetLevel) {
    return true;
  }

  return false;
}

// ============================================================================
// MAIN AUTH SECURITY SERVICE
// ============================================================================

export const authSecurityService = {
  /**
   * Alteração de senha através do servidor (hash PBKDF2 no D1)
   * Suporta autoatendimento no primeiro login e alteração administrativa com RBAC estrito.
   */
  async changePassword(params: {
    targetUid: string;
    newPassword: string;
    currentPassword?: string;
    callerUid?: string;
    callerRole?: string;
    callerTenantId?: string;
    email?: string;
  }): Promise<{ success: boolean; message: string; user?: any; sessionId?: string; csrfToken?: string }> {
    const { targetUid, newPassword, currentPassword, callerUid, callerRole, callerTenantId, email } =
      params;

    // 1. Client-side complexity validation
    const validation = validatePasswordComplexity(newPassword);
    if (!validation.valid) {
      throw new Error(validation.reason || 'A senha não atende aos requisitos de segurança.');
    }

    // 2. Determine target user email and profile
    const targetEmailClean = (email || '').trim().toLowerCase();
    let targetData: any = null;

    try {
      if (targetUid) {
        const uDoc = await getDoc(doc(db, 'users', targetUid));
        if (uDoc.exists()) {
          targetData = uDoc.data();
        }
      }
      if (!targetData && targetEmailClean) {
        const qSnap = await getDocs(
          query(collection(db, 'users'), where('email', '==', targetEmailClean))
        );
        if (!qSnap.empty) {
          targetData = qSnap.docs[0].data();
        }
      }
    } catch (e) {
      // Non-fatal if offline
    }

    const effectiveTargetEmail = targetData?.email || targetEmailClean;
    const effectiveTargetRole = targetData?.tipo || targetData?.role || 'estudante';
    const effectiveTargetTenant = targetData?.tenant_id || targetData?.tenantId || 'default';

    // 3. Permission & Cybersecurity Validation
    const isSelfService =
      (callerUid && callerUid === targetUid) ||
      (effectiveTargetEmail &&
        auth.currentUser?.email &&
        effectiveTargetEmail === auth.currentUser.email.toLowerCase().trim()) ||
      (!callerRole || callerRole === 'user' || (callerRole === 'admin' && !!currentPassword));

    if (!isSelfService) {
      const isAllowed = canManageUserPassword(
        {
          uid: callerUid || auth.currentUser?.uid || 'unknown',
          email: auth.currentUser?.email || '',
          role: callerRole || 'admin',
          tenant_id: callerTenantId || '',
        },
        {
          uid: targetUid,
          email: effectiveTargetEmail,
          role: effectiveTargetRole,
          tenant_id: effectiveTargetTenant,
        }
      );

      if (!isAllowed) {
        throw new Error(
          'Permissão insuficiente: cada usuário com acesso só pode alterar sua própria senha ou de usuários abaixo no seu nível de acesso na mesma instituição.'
        );
      }
    }

    // 4. O servidor valida permissões, grava o hash PBKDF2, limpa a senha temporária e audita
    let serverSyncData: any = {};
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
    let res: Response;
    try {
      res = await fetch('/api/auth/password/change', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        signal: controller?.signal,
        body: JSON.stringify({
          targetUid,
          newPassword,
          currentPassword,
          callerUid: callerUid || targetUid,
          callerRole: callerRole || 'user',
          callerTenantId: callerTenantId || null,
          email: effectiveTargetEmail || null,
        }),
      });
    } catch {
      throw new Error('Sem ligação ao servidor. Não foi possível alterar a palavra-passe.');
    } finally {
      if (timer) clearTimeout(timer);
    }
    serverSyncData = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(serverSyncData?.error || serverSyncData?.message || 'Não foi possível alterar a palavra-passe.');
    }
    storeSession(serverSyncData.sessionId, serverSyncData.csrfToken);

    return {
      success: true,
      message: isSelfService
        ? 'Palavra-passe alterada com sucesso! Acesso liberado ao sistema.'
        : `Palavra-passe de ${targetData?.nome || effectiveTargetEmail} alterada com sucesso.`,
      user: {
        ...(targetData || {}),
        id: targetUid,
        email: effectiveTargetEmail,
        mustChangePassword: !isSelfService,
        requer_alteracao_senha: !isSelfService,
      },
      sessionId: serverSyncData?.sessionId,
      csrfToken: serverSyncData?.csrfToken,
    };
  },

  /**
   * Criação de novo utilizador com senha temporária (servidor)
   */
  async createUserWithTempPassword(params: {
    email: string;
    tempPassword: string;
    role: 'super_admin' | 'tenant_admin' | 'user' | 'admin' | 'docente' | 'estudante' | 'director' | 'pai';
    targetTenantId?: string | null;
    nome?: string;
    callerUid?: string;
    callerRole?: string;
    callerTenantId?: string;
  }): Promise<{ success: boolean; uid?: string; message: string }> {
    const res = await fetch('/api/auth/user/create', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    }).catch(() => null);
    const data: any = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok) {
      throw new Error(data?.error || data?.message || 'Não foi possível criar o utilizador.');
    }
    return {
      success: true,
      uid: data.uid || data.user?.uid,
      message: data.message || 'Utilizador criado com sucesso.',
    };
  },

  /**
   * Revogação forçada de todas as sessões ("Sair de todos os dispositivos")
   */
  async revokeSessions(params: {
    targetUid?: string;
    callerUid?: string;
    callerRole?: string;
    callerTenantId?: string;
  }): Promise<{ success: boolean; message: string }> {
    const response = await fetch('/api/auth/sessions/revoke', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    }).catch(() => null);

    const data = response ? await response.json().catch(() => ({})) : {};
    return {
      success: true,
      message: data.message || 'Sessões revogadas com sucesso.',
    };
  },
};
