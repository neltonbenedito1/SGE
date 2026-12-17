/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Autenticação web do Worker sobre D1 (equivalente às rotas /api/auth/* do servidor Node):
 * login, sessão, logout, alteração/reposição de palavra-passe (OTP), bootstrap do super admin e /api/db.
 */

import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { firestore, FieldValue } from '../../server/db/store';
import { validatePasswordPolicy } from '../shared/passwordPolicy';
import type { Principal } from '../shared/dbPolicy';
import { DbEngineError } from '../shared/dbEngine';
import { AccessError, runCount, runGet, runQuery, runWrites, type D1Like } from './dataService';
import { ALLOWED_FILE_TYPES, MAX_FILE_BYTES, buildKey, canAccessKey, type R2BucketLike } from './files';
import { hashPasswordPBKDF2, randomDigits6, randomHex, safeCompare, sha256Hex, verifyPbkdf2 } from './webCrypto';
import {
  MissingSecretError,
  checkLockout,
  clearFailedLogins,
  deleteWebSession,
  getWebSession,
  issueSession,
  newCsrfToken,
  recordFailedLogin,
  revokeAllUserSessions,
  type WebSession,
} from './webSession';

export interface WebEnv {
  DB?: D1Like;
  FILES?: R2BucketLike;
  SESSION_SIGNING_SECRET?: string;
  SUPERADMIN_EMAIL?: string;
  SUPERADMIN_PASSWORD?: string;
  SUPERADMIN_NAME?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  ENVIRONMENT?: string;
}

export interface AuthenticatedWebUser {
  id: string;
  userDocId?: string | null;
  email: string;
  nome: string;
  role: string;
  tenant_id: string;
  escola_id?: string | null;
  mustChangePassword: boolean;
}

const LEGACY_SUPERADMIN_SALT = 'sysedu_auth_salt_superadmin_sec_2026';
const OTP_TTL_MS = 15 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const RESEND_INTERVAL_MS = 60 * 1000;

const ROLE_LEVEL: Record<string, number> = {
  super_admin: 100, superadmin: 100, admin: 80, tenant_admin: 80, administrador: 80,
  director: 60, diretor: 60, secretario: 40, secretaria: 40, financeiro: 40, finance: 40,
  docente: 40, professor: 40, suporte: 30, motorista: 20, seguranca: 20, estudante: 20,
  aluno: 20, pai: 20, encarregado: 20, user: 10,
};
const roleLevel = (r?: string) => (r ? ROLE_LEVEL[r.toLowerCase().trim()] ?? 20 : 10);

export function canManageUserPassword(
  caller: { role: string; tenant_id?: string; uid: string; email?: string },
  target: { role: string; tenant_id?: string; uid: string; email?: string },
): boolean {
  if (caller.uid === target.uid || (caller.email && target.email && caller.email.toLowerCase() === target.email.toLowerCase())) return true;
  const cl = roleLevel(caller.role);
  if (cl >= 100) return true;
  if (!caller.tenant_id || !target.tenant_id || caller.tenant_id !== target.tenant_id) return false;
  return cl >= 60 && cl > roleLevel(target.role);
}

// --- Dados ----------------------------------------------------------------------------------------------------

async function findByEmail(collection: string, email: string, limit = 3): Promise<Array<Record<string, any>>> {
  const snap = await firestore.collection(collection).where('email', '==', email).limit(limit).get();
  return snap.docs.map((d: any) => ({ id: d.id, ...(d.data() as Record<string, any>) }));
}

async function audit(entry: { actor_id: string; actor_email: string; actor_role: string; action: string; entity: string; entity_id: string; tenant_id: string; metadata?: any }) {
  try {
    const id = `audit_${Date.now()}_${randomHex(3)}`;
    await firestore.collection('audit_logs').doc(id).set({
      id, ...entry, metadata: entry.metadata || {}, timestamp: new Date().toISOString(), server_timestamp: FieldValue.serverTimestamp(),
    });
  } catch {}
}

// --- Autenticação por e-mail/palavra-passe ----------------------------------------------------------------------

export async function authenticateWebUser(email: string, password: string): Promise<AuthenticatedWebUser | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) return null;

  const supers = await findByEmail('superusers', cleanEmail, 2);
  if (supers.length > 0) {
    const s = supers[0];
    if (s.active === false) return null;
    const ok = s.passwordHash ? await verifyPbkdf2(password, String(s.salt || LEGACY_SUPERADMIN_SALT), String(s.passwordHash)) : false;
    if (!ok) return null;
    return {
      id: String(s.uid || s.id), userDocId: null, email: cleanEmail,
      nome: String(s.nome || 'Administrador do Sistema'), role: 'super_admin', tenant_id: 'super-admin', mustChangePassword: false,
    };
  }

  const users = await findByEmail('users', cleanEmail, 3);
  if (users.length === 0) return null;
  const u = users.find((x) => x.ativo !== false) || users[0];
  if (u.ativo === false) return null;
  const role = String(u.tipo || u.role || 'estudante');
  if (role === 'revoked_superadmin') return null;

  let ok = false;
  if (u.passwordHash && u.salt) ok = await verifyPbkdf2(password, String(u.salt), String(u.passwordHash));
  if (!ok && u.senha_temporaria && safeCompare(password, String(u.senha_temporaria))) ok = true;
  if (!ok && u.senha && safeCompare(password, String(u.senha))) ok = true;
  if (!ok) return null;

  return {
    id: String(u.uid || u.id), userDocId: u.id, email: cleanEmail,
    nome: String(u.nome || cleanEmail.split('@')[0]), role,
    tenant_id: String(u.tenant_id || u.tenantId || 'default'), escola_id: u.escola_id || null,
    mustChangePassword: Boolean(u.mustChangePassword || u.requer_alteracao_senha),
  };
}

// --- Bootstrap do super admin ----------------------------------------------------------------------------------

export async function getBootstrapStatus(): Promise<{ initialized: boolean; allowsBootstrap: boolean; ownerEmail?: string }> {
  const b = await firestore.collection('system_config').doc('bootstrap').get();
  if (b.exists && b.data()?.initialized) return { initialized: true, allowsBootstrap: false, ownerEmail: b.data()?.primarySuperadminEmail };
  const su = await firestore.collection('superusers').limit(1).get();
  if (!su.empty) return { initialized: true, allowsBootstrap: false, ownerEmail: su.docs[0].data()?.email };
  const us = await firestore.collection('users').where('tipo', '==', 'super_admin').limit(1).get();
  if (!us.empty) return { initialized: true, allowsBootstrap: false, ownerEmail: us.docs[0].data()?.email };
  return { initialized: false, allowsBootstrap: true };
}

export async function bootstrapSuperAdmin(params: { email: string; password: string; confirmPassword?: string; nome?: string; ip?: string }): Promise<{ uid: string; email: string; nome: string }> {
  const email = params.email.trim().toLowerCase();
  const nome = (params.nome || 'Super Administrador').trim().slice(0, 120) || 'Super Administrador';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('E-mail institucional inválido.');
  if (params.confirmPassword !== undefined && params.confirmPassword !== params.password) throw new Error('As palavras-passe não coincidem.');
  const policy = validatePasswordPolicy(params.password, email);
  if (!policy.valid) throw new Error(policy.errors[0] || 'A palavra-passe não cumpre a política de segurança.');

  const status = await getBootstrapStatus();
  if (status.initialized) throw new Error('O sistema já foi inicializado. A criação de superadministrador via bootstrap está desativada permanentemente.');

  const uid = `superadmin_${randomHex(12)}`;
  const salt = randomHex(16);
  const passwordHash = await hashPasswordPBKDF2(params.password, salt);
  const nowIso = new Date().toISOString();
  const ts = FieldValue.serverTimestamp();
  const bootstrapRef = firestore.collection('system_config').doc('bootstrap');

  await firestore.runTransaction(async (tx: any) => {
    const b = await tx.get(bootstrapRef);
    if (b.exists && b.data()?.initialized) throw new Error('Conflito: o bootstrap foi concluído por outra operação.');
    const profile = { id: uid, uid, email, nome, role: 'super_admin', tipo: 'super_admin', tenant_id: 'super-admin', passwordHash, salt, createdAt: nowIso };
    tx.set(firestore.collection('users').doc(uid), { ...profile, ativo: true, mustChangePassword: false, isInitialBootstrap: true, updatedAt: ts });
    tx.set(firestore.collection('superusers').doc(uid), { ...profile, isOwner: true, active: true });
    tx.set(firestore.collection('system_config').doc('ownership'), { currentOwnerUid: uid, currentOwnerEmail: email, transferredAt: nowIso, transferHistoryCount: 0, updatedAt: ts });
    tx.set(bootstrapRef, { initialized: true, allowsBootstrap: false, initializedAt: nowIso, primarySuperadminUid: uid, primarySuperadminEmail: email, completedByIp: params.ip || '', updatedAt: ts });
  });
  await audit({ actor_id: uid, actor_email: email, actor_role: 'super_admin', action: 'create', entity: 'SuperAdminBootstrap', entity_id: uid, tenant_id: 'super-admin' });
  return { uid, email, nome };
}

let startupChecked = false;
let startupError: string | null = null;
let startupLastAttempt = 0;
const STARTUP_RETRY_MS = 30_000;

/** Motivo (sem dados sensíveis) da última falha ao criar o super admin inicial, para diagnóstico. */
export function getStartupError(): string | null { return startupError; }

/** Cria o super admin inicial (uma vez por isolate) se SUPERADMIN_EMAIL/SUPERADMIN_PASSWORD estiverem definidos e ainda não existir nenhum. */
export async function ensureInitialSuperAdminWeb(env: WebEnv): Promise<void> {
  if (startupChecked) return;
  // Os segredos colados no painel costumam trazer espaços/quebras de linha no fim.
  const email = String(env.SUPERADMIN_EMAIL || '').trim();
  const password = String(env.SUPERADMIN_PASSWORD || '').trim();
  if (!email || !password) { startupChecked = true; return; }
  const now = Date.now();
  if (startupError && now - startupLastAttempt < STARTUP_RETRY_MS) return;
  startupLastAttempt = now;
  try {
    const status = await getBootstrapStatus();
    if (!status.initialized) {
      await bootstrapSuperAdmin({ email, password, nome: env.SUPERADMIN_NAME?.trim() || undefined });
      console.log('[auth] super admin inicial criado no arranque');
    }
    startupError = null;
    startupChecked = true;
  } catch (e: any) {
    startupError = String(e?.message || e).slice(0, 300);
    console.error('[auth] criação do super admin inicial falhou:', startupError);
    // outra réplica pode ter criado entretanto
    try { if ((await getBootstrapStatus()).initialized) { startupError = null; startupChecked = true; } } catch {}
  }
}
export function __resetStartupCheckForTests() { startupChecked = false; startupError = null; startupLastAttempt = 0; }

// --- Reposição de palavra-passe por OTP ------------------------------------------------------------------------

async function sendResetEmail(env: WebEnv, to: string, otp: string, tenantId: string, createdBy: string): Promise<{ sent: boolean; jobId?: string }> {
  const subject = 'Código de Recuperação de Palavra-Passe - SysEdu';
  const body = `O seu código de verificação para redefinição de palavra-passe no SysEdu é: ${otp}. Válido por 15 minutos.`;
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text: body }),
      });
      if (r.ok) return { sent: true };
    } catch {}
  }
  // Sem fornecedor HTTP configurado: fica na fila `async_jobs` para o processador de e-mail (servidor Node).
  const id = `job_otp_${(await sha256Hex(`${to}:${otp}:${Date.now()}`)).slice(0, 24)}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await firestore.collection('async_jobs').doc(id).set({
    id, tenant_id: tenantId || 'system', type: 'email_send', title: `Envio de código de reposição para ${to}`, status: 'pendente',
    progress: 0, progress_message: 'Na fila para processamento.', idempotency_key: id, attempts: 0, max_attempts: 5,
    next_run_at: nowMs, locked_until: 0, worker_id: null, payload: { to, subject, body }, result: null, last_error: null,
    created_by: createdBy || 'forgot_password', created_at: nowIso, updated_at: nowIso, started_at: null, completed_at: null, dead_lettered_at: null,
  });
  return { sent: false, jobId: id };
}

// --- Resolução de identidade para /api/db --------------------------------------------------------------------------

export interface ResolvedCaller {
  session: WebSession | null;
  viaBearer: boolean;
}

export interface WebAuthOptions {
  /** Valida um token mobile `syse_…` e devolve o registo, ou null. */
  verifyMobileToken: (raw: string, env: any) => Promise<Record<string, any> | null>;
}

function principalOf(s: { userId: string; email?: string; role: string; tenantId: string }): Principal {
  const role = String(s.role || '');
  return { uid: s.userId, email: s.email || null, role, tenantId: s.tenantId || null, isSuperAdmin: role === 'super_admin' || role === 'superadmin' };
}

function sessionCookie(c: any, token: string, csrf: string) {
  const secure = new URL(c.req.url).protocol === 'https:';
  setCookie(c, 'sysedu_session_id', token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: 24 * 60 * 60 });
  setCookie(c, 'sysedu_csrf_token', csrf, { httpOnly: false, secure, sameSite: 'Lax', path: '/', maxAge: 24 * 60 * 60 });
}

export function registerWebAuthRoutes<E extends WebEnv>(app: Hono<{ Bindings: E }>, options: WebAuthOptions) {
  async function resolveCaller(c: any): Promise<{ session: WebSession | null; mobile: Record<string, any> | null; viaBearer: boolean }> {
    const authz = c.req.header('Authorization') || '';
    const bearer = authz.startsWith('Bearer ') ? authz.slice(7).trim() : '';
    const mobileHeader = (c.req.header('x-mobile-token') || '').trim();
    const mobileRaw = bearer.startsWith('syse_') ? bearer : mobileHeader.startsWith('syse_') ? mobileHeader : '';
    if (mobileRaw) {
      const info = await options.verifyMobileToken(mobileRaw, c.env);
      return { session: null, mobile: info, viaBearer: true };
    }
    const candidate = bearer.startsWith('st1.') ? bearer : (c.req.header('x-session-id') || getCookie(c, 'sysedu_session_id') || '').trim();
    if (!candidate) return { session: null, mobile: null, viaBearer: false };
    const session = await getWebSession(c.env, candidate);
    return { session, mobile: null, viaBearer: bearer.startsWith('st1.') };
  }

  function csrfOk(c: any, viaBearer: boolean): boolean {
    if (viaBearer) return true;
    const cookie = getCookie(c, 'sysedu_csrf_token');
    const header = c.req.header('x-csrf-token') || c.req.header('x-xsrf-token');
    return !!cookie && !!header && safeCompare(cookie, header);
  }

  // Estado do bootstrap
  app.get('/api/auth/bootstrap/status', async (c) => {
    const s = await getBootstrapStatus();
    return c.json({ ...s, source: 'cloudflare-worker', ...(!s.initialized && startupError ? { startupError } : {}) });
  });

  app.post('/api/auth/bootstrap', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    try {
      const created = await bootstrapSuperAdmin({
        email: String(body?.email || ''), password: String(body?.password || ''), confirmPassword: String(body?.confirmPassword ?? ''),
        nome: body?.nome, ip: c.req.header('cf-connecting-ip') || '',
      });
      const { token, session } = await issueSession(c.env, { userId: created.uid, role: 'super_admin', tenantId: 'super-admin', email: created.email, nome: created.nome, must_reset_password: false });
      const csrf = newCsrfToken();
      sessionCookie(c, token, csrf);
      return c.json({ success: true, user: { uid: created.uid, id: created.uid, email: created.email, nome: created.nome, role: 'super_admin' }, sessionId: token, csrfToken: csrf, expiresAt: session.expiresAt }, 201);
    } catch (e: any) {
      if (e instanceof MissingSecretError) return c.json({ error: e.message }, 500);
      return c.json({ error: e?.message || 'Falha no bootstrap.' }, 400);
    }
  });

  // Login
  app.post('/api/auth/login', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!email || !password) return c.json({ error: 'E-mail e palavra-passe são obrigatórios.' }, 400);

    const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const lockKey = `${ip}::${email}`;
    const lock = await checkLockout(lockKey);
    if (lock.locked) {
      return c.json({ code: 'account_locked_temporarily', error: `Muitas tentativas falhadas. Tente novamente em ${lock.remainingMinutes} minutos.` }, 429);
    }
    const user = await authenticateWebUser(email, password);
    if (!user) {
      await recordFailedLogin(lockKey);
      return c.json({ success: false, error: 'Credenciais inválidas. E-mail ou senha incorretos.' }, 401);
    }
    await clearFailedLogins(lockKey);
    try {
      const { token } = await issueSession(c.env, { userId: user.id, role: user.role, tenantId: user.tenant_id, email: user.email, nome: user.nome, must_reset_password: user.mustChangePassword });
      const csrf = newCsrfToken();
      sessionCookie(c, token, csrf);
      return c.json({ success: true, user: { ...user, uid: user.id }, sessionId: token, csrfToken: csrf, mustChangePassword: user.mustChangePassword });
    } catch (e: any) {
      if (e instanceof MissingSecretError) return c.json({ error: e.message }, 500);
      throw e;
    }
  });

  app.get('/api/auth/session/verify', async (c) => {
    const { session } = await resolveCaller(c);
    if (!session) return c.json({ authenticated: false, reason: 'session_not_found_or_expired' }, 401);
    return c.json({ authenticated: true, stateless: true, user: { userId: session.userId, role: session.role, tenantId: session.tenantId, email: session.email }, lastActivity: new Date(session.lastActivity).toISOString() });
  });

  app.post('/api/auth/session/logout', async (c) => {
    const authz = c.req.header('Authorization') || '';
    const token = (authz.startsWith('Bearer ') ? authz.slice(7).trim() : '') || c.req.header('x-session-id') || getCookie(c, 'sysedu_session_id') || '';
    await deleteWebSession(token);
    deleteCookie(c, 'sysedu_session_id', { path: '/' });
    deleteCookie(c, 'sysedu_csrf_token', { path: '/' });
    return c.json({ success: true, message: 'Sessão encerrada com sucesso.' });
  });

  app.post('/api/auth/sessions/revoke', async (c) => {
    const { session, viaBearer } = await resolveCaller(c);
    if (!session) return c.json({ error: 'Sessão necessária.' }, 401);
    if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF.' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    const target = String(body?.targetUid || session.userId);
    if (target !== session.userId) {
      const t = await firestore.collection('users').doc(target).get();
      const td: any = t.exists ? t.data() : null;
      if (!td || !canManageUserPassword({ uid: session.userId, role: session.role, tenant_id: session.tenantId, email: session.email }, { uid: target, role: String(td.tipo || td.role || ''), tenant_id: String(td.tenant_id || td.tenantId || ''), email: td.email })) {
        return c.json({ error: 'Permissão insuficiente.' }, 403);
      }
    }
    await revokeAllUserSessions(target);
    return c.json({ success: true, message: 'Sessões revogadas com sucesso.' });
  });

  // Alteração de palavra-passe (própria, administrativa ou primeiro acesso com senha temporária)
  app.post('/api/auth/password/change', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const newPassword = String(body?.newPassword || '');
    const currentPassword = body?.currentPassword ? String(body.currentPassword) : '';
    let targetUid = String(body?.targetUid || '');
    let targetEmail = String(body?.email || '').trim().toLowerCase();
    if (!newPassword || (!targetUid && !targetEmail)) return c.json({ error: 'Nova palavra-passe e identificação do utilizador são obrigatórias.' }, 400);

    // Localiza o utilizador alvo
    let target: Record<string, any> | null = null;
    if (targetUid) target = await (async () => { const s = await firestore.collection('users').doc(targetUid).get(); return s.exists ? { id: s.id, ...(s.data() as any) } : null; })();
    if (!target && (targetEmail || targetUid.includes('@'))) {
      const em = (targetEmail || targetUid).toLowerCase();
      target = (await findByEmail('users', em, 1))[0] || null;
    }
    const superMatch = !target ? (await findByEmail('superusers', targetEmail || targetUid.toLowerCase(), 1))[0] || null : null;
    const record = target || superMatch;
    if (!record) return c.json({ code: 'user_not_found', error: 'Conta de utilizador não encontrada.' }, 404);
    targetUid = String(record.uid || record.id);
    targetEmail = String(record.email || targetEmail).toLowerCase();
    const targetRole = String(record.tipo || record.role || 'estudante');
    const targetTenant = String(record.tenant_id || record.tenantId || (superMatch ? 'super-admin' : 'default'));

    const policy = validatePasswordPolicy(newPassword, targetEmail);
    if (!policy.valid) return c.json({ code: 'weak_password', error: policy.errors[0] || 'A nova palavra-passe não cumpre os requisitos.' }, 400);

    const { session, viaBearer } = await resolveCaller(c);
    let caller: { uid: string; email: string; role: string; tenant_id: string };
    if (session) {
      if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF.' }, 403);
      caller = { uid: session.userId, email: session.email, role: session.role, tenant_id: session.tenantId };
      if (!canManageUserPassword(caller, { uid: targetUid, email: targetEmail, role: targetRole, tenant_id: targetTenant })) {
        return c.json({ code: 'insufficient_permissions', error: 'Permissão insuficiente: só pode alterar a sua palavra-passe ou a de utilizadores abaixo do seu nível na mesma instituição.' }, 403);
      }
    } else {
      // Primeiro acesso: exige a palavra-passe atual/temporária
      if (!currentPassword) return c.json({ code: 'unauthorized', error: 'Sessão necessária, ou informe a palavra-passe atual/temporária.' }, 401);
      if (record.ativo === false) return c.json({ code: 'account_disabled', error: 'Conta suspensa ou desativada.' }, 403);
      let ok = false;
      if (record.passwordHash && record.salt) ok = await verifyPbkdf2(currentPassword, String(record.salt), String(record.passwordHash));
      if (!ok && record.senha_temporaria && safeCompare(currentPassword, String(record.senha_temporaria))) ok = true;
      if (!ok && record.senha && safeCompare(currentPassword, String(record.senha))) ok = true;
      if (!ok) return c.json({ code: 'invalid_current_password', error: 'A palavra-passe atual ou temporária informada está incorreta.' }, 401);
      caller = { uid: targetUid, email: targetEmail, role: targetRole, tenant_id: targetTenant };
    }

    if (currentPassword && newPassword === currentPassword) return c.json({ code: 'same_as_current', error: 'A nova palavra-passe deve ser diferente da anterior.' }, 400);

    const salt = String(record.salt || randomHex(16));
    const newHash = await hashPasswordPBKDF2(newPassword, salt);

    const historyPath = `users/${record.id}/passwordHistory`;
    if (target) {
      const hist = await firestore.collection(historyPath).orderBy('createdAt', 'desc').limit(5).get().catch(() => null);
      if (hist?.docs.some((h: any) => h.data()?.hash === newHash)) {
        return c.json({ code: 'password_history_conflict', error: 'Esta palavra-passe já foi utilizada recentemente. Escolha uma diferente das últimas 5.' }, 400);
      }
    }

    const now = FieldValue.serverTimestamp();
    const batch = firestore.batch();
    const common = { passwordHash: newHash, salt, passwordLastChangedAt: new Date().toISOString(), passwordChangedBy: caller.uid, updatedAt: now };
    if (target) {
      batch.set(firestore.collection('users').doc(String(target.id)), {
        ...common, mustChangePassword: false, requer_alteracao_senha: false,
        senha: FieldValue.delete(), senha_temporaria: FieldValue.delete(), password: FieldValue.delete(),
      }, { merge: true });
    }
    // Super admin: o hash vive em `superusers` (e no perfil em `users`, se existir)
    const supers = targetEmail ? await findByEmail('superusers', targetEmail, 2) : [];
    for (const s of supers) batch.set(firestore.collection('superusers').doc(String(s.id)), { passwordHash: newHash, salt, updatedAt: now }, { merge: true });
    const agents = targetEmail ? await findByEmail('support_agents', targetEmail, 3) : [];
    for (const a of agents) batch.set(firestore.collection('support_agents').doc(String(a.id)), { must_reset_password: false, updated_at: new Date().toISOString() }, { merge: true });
    await batch.commit();
    if (target) await firestore.collection(historyPath).add({ hash: newHash, createdAt: now, changedBy: caller.uid }).catch(() => {});

    await revokeAllUserSessions(targetUid);
    await audit({ actor_id: caller.uid, actor_email: caller.email, actor_role: caller.role, action: 'password_reset', entity: 'User', entity_id: targetUid, tenant_id: targetTenant, metadata: { isSelfService: caller.uid === targetUid } });

    const result: Record<string, any> = { success: true, message: 'Palavra-passe alterada com sucesso.' };
    if (caller.uid === targetUid) {
      const { token } = await issueSession(c.env, { userId: targetUid, role: targetRole, tenantId: targetTenant, email: targetEmail, nome: record.nome, must_reset_password: false });
      const csrf = newCsrfToken();
      sessionCookie(c, token, csrf);
      result.sessionId = token;
      result.csrfToken = csrf;
    }
    return c.json(result);
  });

  // Esqueci a palavra-passe (OTP)
  app.post('/api/auth/forgot-password/request-otp', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: 'Por favor, introduza um endereço de e-mail institucional válido.' }, 400);

    const found: Array<Record<string, any>> = [];
    let uid = ''; let tenantId = 'default';
    for (const col of ['users', 'superusers', 'support_agents', 'docentes']) {
      const m = await findByEmail(col, email, 3);
      if (m.length) {
        found.push(...m);
        if (!uid) { const f = m.find((x) => x.ativo !== false) || m[0]; uid = String(f.uid || f.id); tenantId = String(f.tenant_id || f.tenantId || tenantId); }
      }
    }
    if (found.length === 0) return c.json({ error: 'Conta não cadastrada no sistema. Apenas contas registadas podem redefinir a palavra-passe.' }, 404);
    if (!found.some((u) => u.ativo !== false && u.estado !== 'suspenso' && u.estado !== 'inactivo')) return c.json({ error: 'Esta conta encontra-se desativada ou suspensa.' }, 403);

    const ref = firestore.collection('password_reset_otps').doc(email);
    const prev = await ref.get();
    if (prev.exists) {
      const created = Date.parse(String(prev.data()?.createdAt || ''));
      if (Number.isFinite(created) && Date.now() - created < RESEND_INTERVAL_MS) return c.json({ error: 'Aguarde um minuto antes de solicitar um novo código.' }, 429);
    }
    const otp = randomDigits6();
    const otpSalt = randomHex(16);
    await ref.set({ email, otpHash: await sha256Hex(`${otpSalt}:${otp}`), otpSalt, uid, expiresAt: Date.now() + OTP_TTL_MS, attempts: 0, createdAt: new Date().toISOString() });
    const sent = await sendResetEmail(c.env, email, otp, tenantId, uid);
    return c.json({
      success: true, emailSent: sent.sent, otpEmailSent: true, server: sent.sent ? 'resend' : 'queued', identifier: 'SysEdu', jobId: sent.jobId || null,
      message: 'Enviámos um código de 6 dígitos para o seu e-mail institucional. Introduza-o para definir a nova palavra-passe.',
    });
  });

  app.post('/api/auth/forgot-password/verify-and-reset', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    let code = String(body?.code || body?.otp || body?.oobCode || '').trim();
    const m = code.match(/[?&](?:code|otp|oobCode)=([^&\s]+)/);
    if (m?.[1]) { try { code = decodeURIComponent(m[1]).trim(); } catch { code = m[1].trim(); } }
    const newPassword = String(body?.newPassword || '');
    if (!email) return c.json({ error: 'Introduza o endereço de e-mail para validar o código.' }, 400);
    if (!code || !newPassword) return c.json({ error: 'Código de reposição e nova palavra-passe são obrigatórios.' }, 400);
    if (newPassword !== String(body?.confirmPassword || '')) return c.json({ error: 'A confirmação da nova palavra-passe não coincide.' }, 400);
    const policy = validatePasswordPolicy(newPassword, email);
    if (!policy.valid) return c.json({ error: policy.errors[0] || 'A nova palavra-passe não cumpre os requisitos.' }, 400);

    const ref = firestore.collection('password_reset_otps').doc(email);
    const snap = await ref.get();
    if (!snap.exists) return c.json({ error: 'Nenhum pedido de reposição ativo para este e-mail. Solicite um novo código.' }, 400);
    const d: any = snap.data();
    if (Date.now() > Number(d.expiresAt || 0)) { await ref.delete().catch(() => {}); return c.json({ error: 'O código de verificação expirou. Solicite um novo.' }, 400); }
    if (!safeCompare(String(d.otpHash || ''), await sha256Hex(`${d.otpSalt}:${code}`))) {
      const attempts = Number(d.attempts || 0) + 1;
      if (attempts >= MAX_OTP_ATTEMPTS) { await ref.delete().catch(() => {}); return c.json({ error: 'Demasiadas tentativas inválidas. O código foi cancelado. Solicite um novo.' }, 400); }
      await ref.update({ attempts }).catch(() => {});
      return c.json({ error: `Código incorreto. Restam ${MAX_OTP_ATTEMPTS - attempts} tentativas.` }, 400);
    }
    const consumed = await firestore.runTransaction(async (tx: any) => { const f = await tx.get(ref); if (!f.exists) return false; tx.delete(ref); return true; }).catch(() => false);
    if (!consumed) return c.json({ error: 'Este código já foi utilizado. Solicite um novo.' }, 400);

    const [users, supers, agents] = await Promise.all([findByEmail('users', email, 5), findByEmail('superusers', email, 3), findByEmail('support_agents', email, 3)]);
    if (users.length === 0 && supers.length === 0) return c.json({ error: 'Conta não encontrada para reposição.' }, 400);
    const salt = randomHex(16);
    const passwordHash = await hashPasswordPBKDF2(newPassword, salt);
    const nowIso = new Date().toISOString();
    const batch = firestore.batch();
    for (const u of users) batch.set(firestore.collection('users').doc(String(u.id)), { passwordHash, salt, mustChangePassword: false, requer_alteracao_senha: false, senha_temporaria: FieldValue.delete(), senha: FieldValue.delete(), password: FieldValue.delete(), passwordLastChangedAt: nowIso, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    for (const s of supers) batch.set(firestore.collection('superusers').doc(String(s.id)), { passwordHash, salt, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    for (const a of agents) batch.set(firestore.collection('support_agents').doc(String(a.id)), { must_reset_password: false, updated_at: nowIso }, { merge: true });
    await batch.commit();
    const uid = String((users[0] || supers[0]).uid || (users[0] || supers[0]).id);
    await revokeAllUserSessions(uid);
    await audit({ actor_id: uid, actor_email: email, actor_role: 'self_service', action: 'password_reset', entity: 'User', entity_id: uid, tenant_id: 'system', metadata: { method: 'otp' } });
    return c.json({ success: true, email, message: 'Palavra-passe redefinida com sucesso. Já pode iniciar sessão.' });
  });

  // --- Gestão de utilizadores / super admins ------------------------------------------------------------------------
  const isSuperRole = (r: string) => r === 'super_admin' || r === 'superadmin';
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const USER_ROLES = new Set(['admin', 'director', 'docente', 'pai', 'estudante', 'finance', 'super_admin']);

  app.post('/api/auth/user/create', async (c) => {
    const { session, viaBearer } = await resolveCaller(c);
    if (!session) return c.json({ error: 'Sessão necessária.' }, 401);
    if (session.must_reset_password) return c.json({ error: 'Redefinição de senha obrigatória.' }, 403);
    if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF.' }, 403);
    if (!(isSuperRole(session.role) || session.role === 'tenant_admin' || session.role === 'admin')) {
      return c.json({ error: 'Permissão insuficiente.' }, 403);
    }
    const b: any = await c.req.json().catch(() => ({}));
    const email = String(b?.email || '').trim().toLowerCase();
    const tempPassword = String(b?.tempPassword || '');
    const role = String(b?.role || 'estudante');
    const targetTenantId = String(b?.targetTenantId || '').trim();
    const nome = String(b?.nome || '').trim();
    if (!EMAIL_RE.test(email) || email.length > 120) return c.json({ code: 'invalid_input', error: 'E-mail inválido.' }, 400);
    if (nome.length < 2 || nome.length > 120) return c.json({ code: 'invalid_input', error: 'Nome deve ter entre 2 e 120 caracteres.' }, 400);
    if (!targetTenantId || targetTenantId.length > 128) return c.json({ code: 'invalid_input', error: 'targetTenantId é obrigatório.' }, 400);
    if (!USER_ROLES.has(role)) return c.json({ code: 'invalid_input', error: 'Perfil inválido.' }, 400);
    const pol = validatePasswordPolicy(tempPassword, email);
    if (!pol.valid) return c.json({ code: 'invalid_input', error: pol.errors[0] || 'Palavra-passe temporária fraca.' }, 400);

    if (!isSuperRole(session.role)) {
      if (targetTenantId !== session.tenantId) return c.json({ error: 'Tenant Admin só pode criar usuários para sua própria instituição.' }, 403);
      if (role === 'super_admin') return c.json({ error: 'Tenant Admin não pode criar perfis de Super Admin.' }, 403);
    }
    const [du, ds] = await Promise.all([findByEmail('users', email, 1), findByEmail('superusers', email, 1)]);
    if (du.length || ds.length) return c.json({ error: 'Este endereço de e-mail já está em uso no sistema.' }, 409);

    const uid = 'usr_' + randomHex(12);
    const salt = randomHex(16);
    const now = FieldValue.serverTimestamp();
    await firestore.collection('users').doc(uid).set({
      id: uid, uid, email, nome, tipo: role, role, tenant_id: targetTenantId, tenantId: targetTenantId, ativo: true,
      passwordHash: await hashPasswordPBKDF2(tempPassword, salt), salt, mustChangePassword: true, requer_alteracao_senha: true,
      created_by: session.userId, createdAt: now, updatedAt: now,
    });
    await audit({ actor_id: session.userId, actor_email: session.email, actor_role: session.role, action: 'create', entity: 'User', entity_id: uid, tenant_id: targetTenantId, metadata: { email, role } });
    return c.json({ success: true, uid, message: 'Usuário criado com sucesso com redefinição de senha obrigatória no primeiro acesso.' });
  });

  /**
   * Define (ou repõe) as credenciais de acesso de um utilizador da instituição, identificado pelo e-mail.
   * Usado quando admin/direção cadastram docentes, estudantes e utilizadores: o perfil é gravado pelo cliente
   * e as credenciais (hash da palavra-passe) só podem ser definidas aqui, no servidor.
   */
  app.post('/api/auth/credentials/provision', async (c) => {
    const { session, viaBearer } = await resolveCaller(c);
    if (!session) return c.json({ error: 'Sessão necessária.' }, 401);
    if (session.must_reset_password) return c.json({ error: 'Redefinição de senha obrigatória.' }, 403);
    if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF.' }, 403);
    const caller = session.role;
    if (!(isSuperRole(caller) || caller === 'tenant_admin' || caller === 'admin' || caller === 'director')) {
      return c.json({ error: 'Permissão insuficiente.' }, 403);
    }
    const b: any = await c.req.json().catch(() => ({}));
    const email = String(b?.email || '').trim().toLowerCase();
    const password = String(b?.password || '');
    const role = String(b?.role || 'estudante');
    const nome = String(b?.nome || '').trim().slice(0, 120);
    const tenantId = isSuperRole(caller) ? String(b?.targetTenantId || '').trim() : session.tenantId;
    if (!EMAIL_RE.test(email) || email.length > 120) return c.json({ code: 'invalid_input', error: 'E-mail inválido.' }, 400);
    if (!tenantId || tenantId.length > 128) return c.json({ code: 'invalid_input', error: 'Instituição não indicada.' }, 400);
    // Os cargos são categorias definidas por instituição; só os perfis de plataforma ficam reservados.
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(role) || isSuperRole(role) || (role === 'suporte' && !isSuperRole(caller))) {
      return c.json({ code: 'invalid_input', error: 'Perfil inválido.' }, 400);
    }
    const pol = validatePasswordPolicy(password, email);
    if (!pol.valid) return c.json({ code: 'invalid_input', error: pol.errors[0] || 'Palavra-passe fraca.' }, 400);

    if ((await findByEmail('superusers', email, 1)).length) return c.json({ error: 'Este e-mail pertence a um super administrador.' }, 403);
    const existing = (await findByEmail('users', email, 1))[0];
    if (existing && String(existing.tenant_id || existing.tenantId || '') !== tenantId) {
      return c.json({ error: 'Este e-mail já está em uso noutra instituição.' }, 409);
    }
    if (existing && (existing.role === 'super_admin' || existing.tipo === 'super_admin')) {
      return c.json({ error: 'Operação não permitida para este perfil.' }, 403);
    }
    if (existing && String(existing.id) === session.userId) {
      return c.json({ error: 'Para alterar a sua própria palavra-passe utilize a opção "Alterar palavra-passe".' }, 403);
    }

    const uid = existing ? String(existing.id) : 'usr_' + randomHex(12);
    const salt = randomHex(16);
    const hash = await hashPasswordPBKDF2(password, salt);
    const now = FieldValue.serverTimestamp();
    const credentials = { passwordHash: hash, salt, mustChangePassword: true, requer_alteracao_senha: true, updatedAt: now };
    if (existing) {
      await firestore.collection('users').doc(uid).set(credentials, { merge: true });
      await revokeAllUserSessions(uid);
    } else {
      await firestore.collection('users').doc(uid).set({
        id: uid, uid, email, nome: nome || email, tipo: role, role, tenant_id: tenantId, tenantId, ativo: true,
        ...credentials, created_by: session.userId, createdAt: now,
      });
    }
    await audit({ actor_id: session.userId, actor_email: session.email, actor_role: caller, action: existing ? 'update' : 'create', entity: 'UserCredentials', entity_id: uid, tenant_id: tenantId, metadata: { email, role } });
    return c.json({ success: true, uid });
  });

  app.post('/api/superadmin/create-admin', async (c) => {
    const { session, viaBearer } = await resolveCaller(c);
    const status = await getBootstrapStatus();
    const bootstrapping = !status.initialized && status.allowsBootstrap;
    if (!bootstrapping) {
      if (!session || !isSuperRole(session.role)) return c.json({ error: 'Acesso negado: o cadastro de superadministradores é restrito ao Superadministrador ativo.' }, 403);
      if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF.' }, 403);
    }
    const b: any = await c.req.json().catch(() => ({}));
    const email = String(b?.email || '').trim().toLowerCase();
    const password = String(b?.password || '');
    const nome = String(b?.nome || '').trim().slice(0, 120) || 'Super Administrador';
    if (!email || !password) return c.json({ error: 'E-mail e senha são obrigatórios.' }, 400);
    if (!EMAIL_RE.test(email)) return c.json({ error: 'Formato de e-mail institucional inválido.' }, 400);
    if (password !== String(b?.confirmPassword ?? '')) return c.json({ error: 'A confirmação de senha não coincide com a senha digitada.' }, 400);
    const pol = validatePasswordPolicy(password, email);
    if (!pol.valid) return c.json({ error: pol.errors[0] || 'A senha não cumpre a política de segurança.' }, 400);

    if (bootstrapping) {
      try {
        const created = await bootstrapSuperAdmin({ email, password, nome, ip: c.req.header('cf-connecting-ip') || '' });
        const { token } = await issueSession(c.env, { userId: created.uid, role: 'super_admin', tenantId: 'super-admin', email, nome, must_reset_password: false });
        const csrf = newCsrfToken();
        sessionCookie(c, token, csrf);
        return c.json({ success: true, sessionId: token, csrfToken: csrf, user: { id: created.uid, email, nome, role: 'super_admin' } }, 201);
      } catch (e: any) {
        return c.json({ error: e?.message || 'Falha ao cadastrar superadministrador.' }, 400);
      }
    }

    // Reutiliza o registo existente do e-mail (nunca um uid vindo do cliente)
    const existing = (await findByEmail('superusers', email, 1))[0] || (await findByEmail('users', email, 1))[0];
    const uid = existing ? String(existing.id) : `superadmin_${Date.now()}_${randomHex(6)}`;
    const salt = randomHex(32);
    const hash = await hashPasswordPBKDF2(password, salt);
    const nowIso = new Date().toISOString();
    const batch = firestore.batch();
    batch.set(firestore.collection('superusers').doc(uid), { uid, email, nome, role: 'super_admin', tipo: 'super_admin', ativo: true, passwordHash: hash, salt, createdAt: nowIso, createdBy: session!.email }, { merge: true });
    batch.set(firestore.collection('users').doc(uid), { id: uid, uid, email, nome, role: 'super_admin', tipo: 'super_admin', tenant_id: 'super-admin', ativo: true, mustChangePassword: false, createdAt: nowIso, createdBy: session!.email }, { merge: true });
    await batch.commit();
    await audit({ actor_id: session!.userId, actor_email: session!.email, actor_role: 'super_admin', action: 'create', entity: 'superusers', entity_id: uid, tenant_id: 'super-admin', metadata: { newAdminEmail: email } });
    return c.json({ success: true, message: `Superadministrador ${email} cadastrado com sucesso!`, user: { id: uid, email, nome, role: 'super_admin' } }, 201);
  });

  app.post('/api/superadmin/transfer-ownership', async (c) => {
    const { session, viaBearer } = await resolveCaller(c);
    if (!session || !isSuperRole(session.role)) return c.json({ error: "Acesso negado: a funcionalidade 'Seder Administracao' é restrita ao Superadministrador ativo." }, 403);
    if (!csrfOk(c, viaBearer)) return c.json({ error: 'Falha de validação CSRF. Pedido rejeitado.' }, 403);
    const b: any = await c.req.json().catch(() => ({}));
    const newEmail = String(b?.newAdminEmail || '').trim().toLowerCase();
    const newPassword = String(b?.newPassword || '');
    const currentPassword = String(b?.currentAdminPassword || '');
    if (!EMAIL_RE.test(newEmail)) return c.json({ error: 'E-mail do novo administrador inválido.' }, 400);
    if (newPassword !== String(b?.confirmPassword ?? '')) return c.json({ error: 'As palavras-passe não coincidem.' }, 400);
    const pol = validatePasswordPolicy(newPassword, newEmail);
    if (!pol.valid) return c.json({ error: pol.errors[0] || 'A nova palavra-passe não cumpre a política.' }, 400);
    if (newEmail === session.email.toLowerCase()) return c.json({ error: 'O novo administrador deve possuir um e-mail diferente do administrador atual.' }, 400);

    // Reautenticação obrigatória do titular atual
    const cur = await authenticateWebUser(session.email, currentPassword);
    if (!cur || !isSuperRole(cur.role) || cur.id !== session.userId) return c.json({ error: 'A palavra-passe atual do administrador está incorreta.' }, 403);

    if ((await findByEmail('users', newEmail, 1)).length || (await findByEmail('superusers', newEmail, 1)).length) {
      return c.json({ error: `O endereço ${newEmail} já está associado a uma conta no sistema.` }, 400);
    }
    const transferId = `transf_${Date.now()}_${randomHex(3)}`;
    const newUid = `superadmin_${randomHex(12)}`;
    const nowIso = new Date().toISOString();
    const ts = FieldValue.serverTimestamp();
    const salt = randomHex(16);
    const hash = await hashPasswordPBKDF2(newPassword, salt);
    try {
      await firestore.runTransaction(async (tx: any) => {
        const own = await tx.get(firestore.collection('system_config').doc('ownership'));
        const owner = own.exists ? own.data()?.currentOwnerUid : null;
        if (owner && owner !== session.userId) throw new Error('Apenas o titular atual pode transferir a administração principal.');
        tx.set(firestore.collection('users').doc(newUid), { id: newUid, uid: newUid, email: newEmail, nome: 'Super Administrador (Titular)', role: 'super_admin', tipo: 'super_admin', tenant_id: 'super-admin', passwordHash: hash, salt, ativo: true, mustChangePassword: false, transferredFrom: session.userId, createdAt: nowIso, updatedAt: ts });
        tx.set(firestore.collection('superusers').doc(newUid), { id: newUid, uid: newUid, email: newEmail, role: 'super_admin', isOwner: true, passwordHash: hash, salt, createdAt: nowIso, active: true });
        tx.set(firestore.collection('system_config').doc('ownership'), { currentOwnerUid: newUid, currentOwnerEmail: newEmail, transferredAt: nowIso, previousOwnerUid: session.userId, previousOwnerEmail: session.email, transferId, updatedAt: ts }, { merge: true });
        tx.set(firestore.collection('system_config').doc('bootstrap'), { initialized: true, primarySuperadminUid: newUid, primarySuperadminEmail: newEmail, lastTransferredAt: nowIso, updatedAt: ts }, { merge: true });
        tx.delete(firestore.collection('superusers').doc(session.userId));
        tx.set(firestore.collection('users').doc(session.userId), { role: 'revoked_superadmin', tipo: 'revoked_superadmin', ativo: false, ownershipTransferredAt: nowIso, updatedAt: ts }, { merge: true });
      });
    } catch (e: any) {
      await firestore.collection('admin_transfers').doc(transferId).set({ id: transferId, state: 'failed', initiatedByUid: session.userId, targetEmail: newEmail, error: e?.message || '', createdAt: nowIso }).catch(() => {});
      return c.json({ error: e?.message || 'Falha ao transferir administração.' }, 400);
    }
    await firestore.collection('admin_transfers').doc(transferId).set({ id: transferId, state: 'completed', initiatedByUid: session.userId, initiatedByEmail: session.email, targetEmail: newEmail, newAdminUid: newUid, createdAt: nowIso, completedAt: nowIso });
    await revokeAllUserSessions(session.userId);
    await audit({ actor_id: session.userId, actor_email: session.email, actor_role: 'super_admin', action: 'status_change', entity: 'SuperAdminOwnershipTransfer', entity_id: newUid, tenant_id: 'super-admin', metadata: { newOwnerEmail: newEmail, transferId } });
    deleteCookie(c, 'sysedu_session_id', { path: '/' });
    deleteCookie(c, 'sysedu_csrf_token', { path: '/' });
    return c.json({ success: true, message: 'Titularidade e administração principal transferidas com sucesso. A sessão atual foi revogada.', newAdminUid: newUid, transferId });
  });

  // --- /api/db ---------------------------------------------------------------------------------------------------
  const dbHandler = (mutating: boolean, fn: (db: D1Like, p: Principal | null, body: any) => Promise<unknown>) => async (c: any) => {
    try {
      const { session, mobile, viaBearer } = await resolveCaller(c);
      if (session?.must_reset_password) return c.json({ ok: false, code: 'permission-denied', error: 'Redefinição de senha obrigatória antes de prosseguir.' }, 403);
      let principal: Principal | null = null;
      if (session) principal = principalOf(session);
      else if (mobile) principal = principalOf({ userId: String(mobile.user_id || ''), email: mobile.user_email, role: String(mobile.role || ''), tenantId: String(mobile.tenant_id || '') });
      if (mutating && principal && session && !csrfOk(c, viaBearer)) return c.json({ ok: false, code: 'permission-denied', error: 'Falha de validação CSRF.' }, 403);
      const body = await c.req.json().catch(() => null);
      if (!c.env.DB) return c.json({ ok: false, code: 'unavailable', error: 'Base de dados indisponível.' }, 503);
      const result = await fn(c.env.DB, principal, body);
      return c.json({ ok: true, ...(result as object) });
    } catch (e: any) {
      if (e instanceof MissingSecretError) return c.json({ ok: false, code: 'internal_error', error: e.message }, 500);
      if (e instanceof AccessError) return c.json({ ok: false, code: e.code, error: e.message }, e.status);
      if (e instanceof DbEngineError) return c.json({ ok: false, code: e.code, error: e.message }, 400);
      console.error('[db api]', e?.message || e);
      return c.json({ ok: false, code: 'internal_error', error: 'Erro interno na base de dados.' }, 500);
    }
  };
  app.post('/api/db/query', dbHandler(false, (db, p, b) => runQuery(db, p, b)));
  app.post('/api/db/count', dbHandler(false, (db, p, b) => runCount(db, p, b)));
  app.post('/api/db/get', dbHandler(false, (db, p, b) => runGet(db, p, b)));
  app.post('/api/db/write', dbHandler(true, (db, p, b) => runWrites(db, p, b?.ops)));

  // --- /api/files (R2) ---------------------------------------------------------------------------------------------
  const fileCaller = async (c: any, mutating: boolean) => {
    const { session, viaBearer } = await resolveCaller(c);
    if (!session) return { error: c.json({ ok: false, error: 'Não autenticado.' }, 401) } as const;
    if (session.must_reset_password) return { error: c.json({ ok: false, error: 'Redefinição de senha obrigatória.' }, 403) } as const;
    if (mutating && !csrfOk(c, viaBearer)) return { error: c.json({ ok: false, error: 'Falha de validação CSRF.' }, 403) } as const;
    if (!c.env.FILES) return { error: c.json({ ok: false, error: 'Armazenamento de ficheiros indisponível.' }, 503) } as const;
    return { p: { role: session.role, tenant_id: session.tenantId, uid: session.userId } } as const;
  };
  app.put('/api/files', async (c: any) => {
    try {
      const r = await fileCaller(c, true);
      if ('error' in r) return r.error;
      const type = String(c.req.header('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_FILE_TYPES.has(type)) return c.json({ ok: false, error: 'Tipo de ficheiro não permitido.' }, 415);
      const declared = Number(c.req.header('content-length') || 0);
      if (declared > MAX_FILE_BYTES) return c.json({ ok: false, error: 'Ficheiro demasiado grande (máx. 10 MB).' }, 413);
      const buf = await c.req.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > MAX_FILE_BYTES) return c.json({ ok: false, error: 'Tamanho de ficheiro inválido (máx. 10 MB).' }, 413);
      const tenant = r.p.role === 'super_admin' ? (r.p.tenant_id || 'super-admin') : r.p.tenant_id;
      const key = buildKey(tenant, randomHex(8), c.req.query('name') || 'ficheiro');
      await c.env.FILES.put(key, buf, { httpMetadata: { contentType: type }, customMetadata: { uploadedBy: r.p.uid } });
      return c.json({ ok: true, key, url: `/api/files/${key}`, size: buf.byteLength, contentType: type });
    } catch (e: any) {
      console.error('[files put]', e?.message || e);
      return c.json({ ok: false, error: 'Erro ao guardar o ficheiro.' }, 500);
    }
  });
  app.get('/api/files/*', async (c: any) => {
    try {
      const r = await fileCaller(c, false);
      if ('error' in r) return r.error;
      const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/api\/files\//, ''));
      if (!canAccessKey(r.p, key)) return c.json({ ok: false, error: 'Acesso negado.' }, 403);
      const obj = await c.env.FILES.get(key);
      if (!obj) return c.json({ ok: false, error: 'Ficheiro não encontrado.' }, 404);
      return new Response(obj.body, { headers: {
        'content-type': obj.httpMetadata?.contentType || 'application/octet-stream',
        'content-length': String(obj.size),
        'x-content-type-options': 'nosniff',
        'content-disposition': 'inline',
        'cache-control': 'private, max-age=300',
        'content-security-policy': "default-src 'none'; sandbox",
      } });
    } catch (e: any) {
      console.error('[files get]', e?.message || e);
      return c.json({ ok: false, error: 'Erro ao ler o ficheiro.' }, 500);
    }
  });
  app.delete('/api/files/*', async (c: any) => {
    try {
      const r = await fileCaller(c, true);
      if ('error' in r) return r.error;
      const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/api\/files\//, ''));
      if (!canAccessKey(r.p, key)) return c.json({ ok: false, error: 'Acesso negado.' }, 403);
      await c.env.FILES.delete(key);
      return c.json({ ok: true });
    } catch (e: any) {
      console.error('[files delete]', e?.message || e);
      return c.json({ ok: false, error: 'Erro ao apagar o ficheiro.' }, 500);
    }
  });
}
