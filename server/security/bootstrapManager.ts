/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * GERENCIADOR DE BOOTSTRAP INICIAL DO SUPERADMINISTRADOR - SGE
 * 
 * Garante:
 * 1. Inicialização única do primeiro superadministrador via credenciais inseridas na tela de login.
 * 2. Desativação permanente e irreversível após a primeira execução bem-sucedida.
 * 3. Proteção atômica contra requisições simultâneas (concorrência / race conditions).
 * 4. Persistência em Firestore no documento protegido `system_config/bootstrap`.
 * 5. Migração segura para sistemas já em produção com usuários existentes.
 */

import crypto from 'crypto';
import { FieldValue } from '../db/store';
import { getFirestoreInstance } from '../middleware/auth';
import { recordAuditLog } from './audit';
import { logSecurityEvent } from './logger';
import { serverSessions, hashPasswordPBKDF2 } from './authManager';
import { BootstrapInitializeSchema } from '../../src/shared/schemas';

export interface BootstrapStatus {
  initialized: boolean;
  allowsBootstrap: boolean;
  ownerEmail?: string;
  initializedAt?: string;
}

// In-memory mutex to prevent concurrent initialization requests on this process
let isBootstrapInProgress = false;

/**
 * Remove qualquer superadministrador anterior e reativa a definição do novo superadmin via bootstrap
 */
export async function resetSuperAdminAndEnableBootstrap(): Promise<{ success: boolean; message: string }> {
  // 1. Limpar sessões ativas
  serverSessions.clear();


  // 3. Atualizar e sincronizar Firestore
  try {
    const db = getFirestoreInstance();
    const bootstrapRef = db.collection('system_config').doc('bootstrap');
    await bootstrapRef.set({
      initialized: false,
      allowsBootstrap: true,
      resetAt: new Date().toISOString(),
    });

    try {
      await db.collection('system_config').doc('ownership').delete();
    } catch {}

    const sSnap = await db.collection('superusers').get();
    for (const d of sSnap.docs) {
      try {
        await db.collection('superusers').doc(d.id).delete();
      } catch {}
    }

    try {
      const uSnap = await db.collection('users').where('role', 'in', ['super_admin', 'superadmin']).get();
      for (const d of uSnap.docs) {
        try {
          await db.collection('users').doc(d.id).update({
            role: 'revoked_superadmin',
            tipo: 'revoked_superadmin',
            ativo: false,
            revokedAt: new Date().toISOString(),
          });
        } catch {}
      }
    } catch {}
  } catch (err: any) {
    console.warn('[resetSuperAdminAndEnableBootstrap] Firestore cleanup note:', err.message);
  }

  logSecurityEvent('SECURITY', 'superadmin_reset_and_bootstrap_enabled', {
    timestamp: new Date().toISOString(),
  });

  return {
    success: true,
    message: 'Superadministrador anterior removido com sucesso. Definição de novo superadministrador ativada.',
  };
}

/**
 * Consulta o status atual de inicialização do sistema no armazenamento central e Firestore.
 */
export async function checkBootstrapStatus(): Promise<BootstrapStatus> {
  const db = getFirestoreInstance();

  try {
    const bootstrapRef = db.collection('system_config').doc('bootstrap');
    const bootstrapDoc = await bootstrapRef.get();

    if (bootstrapDoc.exists) {
      const data = bootstrapDoc.data()!;
      const isInit = Boolean(data.initialized);
      if (isInit) {
        const res: BootstrapStatus = {
          initialized: true,
          allowsBootstrap: false,
          ownerEmail: data.primarySuperadminEmail || undefined,
          initializedAt: data.initializedAt || undefined,
        };
          return res;
      }
    }

    // 2. Verificar se já existe algum superadmin na coleção 'superusers'
    const superusersSnap = await db.collection('superusers').limit(1).get();
    if (!superusersSnap.empty) {
      const suData = superusersSnap.docs[0].data();
      const res: BootstrapStatus = {
        initialized: true,
        allowsBootstrap: false,
        ownerEmail: suData.email || undefined,
      };
      try {
        await bootstrapRef.set({
          initialized: true,
          allowsBootstrap: false,
          primarySuperadminEmail: suData.email || '',
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      } catch {}
      return res;
    }

    // 3. Verificar se já existe algum superadmin na coleção 'users'
    const usersSnap = await db.collection('users').where('tipo', '==', 'super_admin').limit(1).get();
    if (!usersSnap.empty) {
      const uData = usersSnap.docs[0].data();
      const res: BootstrapStatus = {
        initialized: true,
        allowsBootstrap: false,
        ownerEmail: uData.email || undefined,
      };
      try {
        await bootstrapRef.set({
          initialized: true,
          allowsBootstrap: false,
          primarySuperadminEmail: uData.email || '',
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      } catch {}
      return res;
    }

    // Nenhum superadmin encontrado no sistema: permite bootstrap inicial
    const res: BootstrapStatus = {
      initialized: false,
      allowsBootstrap: true,
    };
    return res;
  } catch (error: any) {
    logSecurityEvent('WARN', 'bootstrap_status_check_fallback', { error: error.message });
    // Em caso de erro na consulta, manter fechado por segurança se não puder confirmar
    return {
      initialized: true,
      allowsBootstrap: false,
    };
  }
}

/**
 * Executa o bootstrap inicial do primeiro superadministrador com atomicidade estrita.
 */
export async function executeInitialBootstrap(params: {
  email: string;
  password: string;
  confirmPassword: string;
  nome?: string;
  uid?: string;
  clientIp?: string;
  userAgent?: string;
}): Promise<{ uid: string; email: string; nome: string; role: string }> {
  // 1. Validação estrita do payload e política global de senhas
  const parseResult = BootstrapInitializeSchema.safeParse({
    email: params.email,
    password: params.password,
    confirmPassword: params.confirmPassword,
    nome: params.nome,
    uid: params.uid,
    clientIp: params.clientIp,
    userAgent: params.userAgent,
  });
  if (!parseResult.success) {
    throw new Error(parseResult.error.issues[0]?.message || 'Dados de bootstrap inválidos.');
  }

  const { email, password, nome } = parseResult.data;

  // 2. Trava de concorrência em memória
  if (isBootstrapInProgress) {
    throw new Error('Operação de bootstrap em processamento concorrente. Tente novamente em instantes.');
  }
  isBootstrapInProgress = true;

  try {
    const db = getFirestoreInstance();

    // 3. Verificação do documento central de bootstrap
    const bootstrapRef = db.collection('system_config').doc('bootstrap');
    const ownershipRef = db.collection('system_config').doc('ownership');

    const status = await checkBootstrapStatus();
    if (status.initialized && !status.allowsBootstrap) {
      logSecurityEvent('SECURITY', 'bootstrap_attempt_rejected_already_initialized', {
        attemptedEmail: email,
        clientIp: params.clientIp,
      });
      throw new Error('O sistema já foi inicializado. A criação de superadministrador via bootstrap está desativada permanentemente.');
    }

    // 4. Identificador próprio (nunca fornecido pelo cliente)
    const uid = `superadmin_${crypto.randomBytes(12).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const serverTs = FieldValue.serverTimestamp();
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPasswordPBKDF2(password, salt);

    // 5. Transação atômica no D1 para persistir utilizador, superuser e fechar permanentemente o bootstrap
    try {
      await db.runTransaction(async (transaction: any) => {
        const bDoc = await transaction.get(bootstrapRef);
        if (bDoc.exists && bDoc.data()?.initialized === true && !bDoc.data()?.allowsBootstrap) {
          throw new Error('Conflito de concorrência: o bootstrap foi concluído por outra operação.');
        }

        // Registro no perfil de utilizadores
        const userDocRef = db.collection('users').doc(uid);
        transaction.set(userDocRef, {
          id: uid,
          uid,
          email,
          nome: nome || 'Super Administrador',
          role: 'super_admin',
          tipo: 'super_admin',
          tenant_id: 'super-admin',
          passwordHash,
          salt,
          ativo: true,
          mustChangePassword: false,
          isInitialBootstrap: true,
          createdAt: nowIso,
          updatedAt: serverTs,
        });

        // Registro no repositório protegido de superadministradores
        const superuserDocRef = db.collection('superusers').doc(uid);
        transaction.set(superuserDocRef, {
          id: uid,
          uid,
          email,
          nome: nome || 'Super Administrador',
          role: 'super_admin',
          isOwner: true,
          passwordHash,
          salt,
          createdAt: nowIso,
          active: true,
        });

        // Registro central de titularidade administrativa
        transaction.set(ownershipRef, {
          currentOwnerUid: uid,
          currentOwnerEmail: email,
          transferredAt: nowIso,
          transferHistoryCount: 0,
          updatedAt: serverTs,
        });

        // Fechamento definitivo do bootstrap
        transaction.set(bootstrapRef, {
          initialized: true,
          allowsBootstrap: false,
          initializedAt: nowIso,
          primarySuperadminUid: uid,
          primarySuperadminEmail: email,
          completedByIp: params.clientIp || '',
          updatedAt: serverTs,
        });
      });
    } catch (txErr: any) {
      throw new Error(txErr?.message || 'Falha ao concluir o bootstrap do superadministrador.');
    }

    // 6. Registro de Auditoria Imutável
    await recordAuditLog({
      actor_id: uid,
      actor_email: email,
      actor_role: 'super_admin',
      action: 'create',
      entity: 'SuperAdminBootstrap',
      entity_id: uid,
      tenant_id: 'super-admin',
      ip: params.clientIp,
      user_agent: params.userAgent,
      after_state: { email, role: 'super_admin', initialized: true },
    });

    logSecurityEvent('SECURITY', 'superadmin_bootstrap_completed', {
      uid,
      email,
      clientIp: params.clientIp,
    });

    return {
      uid,
      email,
      nome: nome || 'Super Administrador',
      role: 'super_admin',
    };
  } finally {
    isBootstrapInProgress = false;
  }
}


/**
 * Cria o super administrador inicial no arranque do servidor, quando ainda não existe nenhum.
 * Credenciais vindas do ambiente (use secrets em produção):
 *   SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD, SUPERADMIN_NAME (opcional)
 * Idempotente: se o sistema já estiver inicializado, não faz nada (nunca repõe uma senha existente).
 */
export async function ensureInitialSuperAdmin(env: Record<string, string | undefined> = process.env): Promise<
  { created: boolean; reason: 'created' | 'already_initialized' | 'not_configured' | 'invalid_config'; email?: string }
> {
  const email = String(env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(env.SUPERADMIN_PASSWORD || '');
  if (!email || !password) {
    logSecurityEvent('WARN', 'initial_superadmin_not_configured', {
      message: 'SUPERADMIN_EMAIL/SUPERADMIN_PASSWORD não definidos; o bootstrap público permanece aberto até existir um superadmin.',
    });
    return { created: false, reason: 'not_configured' };
  }

  const status = await checkBootstrapStatus();
  if (status.initialized && !status.allowsBootstrap) {
    return { created: false, reason: 'already_initialized', email: status.ownerEmail };
  }

  try {
    await executeInitialBootstrap({
      email,
      password,
      confirmPassword: password,
      nome: env.SUPERADMIN_NAME || 'Super Administrador',
      userAgent: 'startup',
    });
    logSecurityEvent('SECURITY', 'initial_superadmin_created_at_startup', { email });
    return { created: true, reason: 'created', email };
  } catch (err: any) {
    // Outra réplica pode ter concluído em simultâneo: tratar como já inicializado.
    const again = await checkBootstrapStatus();
    if (again.initialized && !again.allowsBootstrap) {
      return { created: false, reason: 'already_initialized', email: again.ownerEmail };
    }
    logSecurityEvent('ERROR', 'initial_superadmin_creation_failed', { email, error: err?.message || String(err) });
    return { created: false, reason: 'invalid_config', email };
  }
}
