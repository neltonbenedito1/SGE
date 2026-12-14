/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Serviço de reposição de palavra-passe (SysEdu) — autenticação própria sobre D1.
 * - Gera um OTP de 6 dígitos, guardado apenas como hash SHA-256 (+ sal) em `password_reset_otps` (coleção só-servidor)
 * - Envia o código por e-mail através da fila `email_send` (SMTP configurado ou servidor padrão da plataforma)
 * - Conclui a reposição gravando o hash PBKDF2-SHA512 e revogando as sessões ativas
 */

import crypto from 'crypto';
import { FieldValue } from '../db/store';
import { getFirestoreInstance, invalidateAuthResolutionCache } from '../middleware/auth';
import { hashPasswordPBKDF2, timingSafeCompare, revokeUserSessions } from '../security/authManager';
import { validatePasswordPolicy } from '../../src/shared/passwordPolicy';
import { logSecurityEvent } from '../security/logger';
import { recordAuditLog } from '../security/audit';
import { enqueueJob } from './asyncJobQueue';
import {
  DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
  DEFAULT_PLATFORM_EMAIL_SERVER_ID,
  resolvePlatformEmailSender,
  resolveEffectiveSmtpTransport,
} from '../../src/shared/emailDefaults';

const OTP_TTL_MS = 15 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MIN_RESEND_INTERVAL_MS = 60 * 1000;

function hashOtp(otp: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
}

/** Aceita o código puro ou um texto/URL que o contenha (ex.: `?code=123456`). */
export function extractResetCode(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  const param = trimmed.match(/[?&](?:code|otp|oobCode)=([^&\s]+)/);
  if (param?.[1]) {
    try {
      return decodeURIComponent(param[1]).trim();
    } catch {
      return param[1].trim();
    }
  }
  return trimmed;
}

async function findAccountForReset(cleanEmail: string): Promise<{
  exists: boolean;
  disabled: boolean;
  uid: string;
  tenantId: string;
}> {
  const db = getFirestoreInstance();
  let exists = false;
  let disabled = false;
  let uid = '';
  let tenantId = 'default';

  for (const colName of ['users', 'superusers', 'support_agents', 'docentes'] as const) {
    try {
      const snap = await db.collection(colName).where('email', '==', cleanEmail).limit(3).get();
      if (snap.empty) continue;
      exists = true;
      const isInactive = (d: any) => {
        const data = d.data() || {};
        return data.ativo === false || data.estado === 'suspenso' || data.estado === 'inactivo';
      };
      const chosen = snap.docs.find((d: any) => !isInactive(d)) || snap.docs[0];
      const data = chosen.data() || {};
      uid = String(data.uid || chosen.id);
      if (data.tenant_id || data.tenantId) tenantId = String(data.tenant_id || data.tenantId);
      disabled = snap.docs.every(isInactive);
      break;
    } catch {
      // continua nas restantes coleções
    }
  }

  return { exists, disabled, uid, tenantId };
}

async function resolveSmtpConfig(): Promise<Record<string, any> | undefined> {
  if (process.env.EMAIL_MODE === 'noreplay' || process.env.EMAIL_MODE === 'simulation') return undefined;
  const envHost = (process.env.SMTP_HOST || '').trim();
  if (envHost && envHost.toLowerCase() !== DEFAULT_PLATFORM_EMAIL_SERVER_ID && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const sender = resolvePlatformEmailSender(undefined, process.env.SMTP_FROM || process.env.SMTP_USER, process.env.SMTP_SENDER_NAME);
    return {
      host: envHost,
      port: Number(process.env.SMTP_PORT) || 587,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      sender_email: sender.senderEmail,
      sender_name: sender.senderName,
      status: 'ativo',
    };
  }
  try {
    const globalSmtp = await getFirestoreInstance().collection('smtp_configs').doc('system_global').get();
    if (globalSmtp.exists) {
      const d = globalSmtp.data() || {};
      if (resolveEffectiveSmtpTransport(d, process.env).mode === 'smtp') return d;
    }
  } catch {
    // usa o servidor padrão
  }
  return undefined;
}

export async function requestPasswordReset(email: string): Promise<{
  ok: boolean;
  status: number;
  message?: string;
  error?: string;
  otpEmailSent?: boolean;
  server?: string;
  identifier?: string;
  jobId?: string | null;
}> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, status: 400, error: 'Por favor, introduza um endereço de e-mail institucional válido.' };
  }

  const account = await findAccountForReset(cleanEmail);
  if (!account.exists) {
    return { ok: false, status: 404, error: 'Conta não cadastrada no sistema. Apenas contas registadas podem redefinir a palavra-passe.' };
  }
  if (account.disabled) {
    return { ok: false, status: 403, error: 'Esta conta encontra-se desativada ou suspensa. Contacte a administração.' };
  }

  const db = getFirestoreInstance();
  const existing = await db.collection('password_reset_otps').doc(cleanEmail).get().catch(() => null);
  if (existing && existing.exists) {
    const created = Date.parse(String(existing.data()?.createdAt || ''));
    if (Number.isFinite(created) && Date.now() - created < MIN_RESEND_INTERVAL_MS) {
      return { ok: false, status: 429, error: 'Aguarde um minuto antes de solicitar um novo código.' };
    }
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpSalt = crypto.randomBytes(16).toString('hex');
  await db.collection('password_reset_otps').doc(cleanEmail).set({
    email: cleanEmail,
    otpHash: hashOtp(otp, otpSalt),
    otpSalt,
    uid: account.uid || '',
    expiresAt: Date.now() + OTP_TTL_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
  });

  const smtpConfig = await resolveSmtpConfig();
  const { job } = await enqueueJob({
    tenantId: account.tenantId || 'system',
    type: 'email_send',
    title: `Envio de código de reposição para ${cleanEmail}`,
    idempotencyKey: `otp:${cleanEmail}:${otpSalt}`,
    payload: {
      to: cleanEmail,
      subject: `Código de Recuperação de Palavra-Passe - ${DEFAULT_PLATFORM_EMAIL_IDENTIFIER}`,
      body: `O seu código de verificação para redefinição de palavra-passe no SysEdu é: ${otp}. Válido por 15 minutos.`,
      ...(smtpConfig ? { smtpConfig } : {}),
    },
    createdBy: account.uid || 'forgot_password',
  });

  logSecurityEvent('INFO', 'password_reset_otp_sent', { email: cleanEmail, uid: account.uid || undefined });

  return {
    ok: true,
    status: 200,
    otpEmailSent: true,
    server: smtpConfig ? 'smtp' : 'platform_default',
    identifier: DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
    jobId: job.id,
    message: 'Enviámos um código de 6 dígitos para o seu e-mail institucional. Introduza-o para definir a nova palavra-passe.',
  };
}

async function applyResetPassword(params: { email: string; uid?: string; newPassword: string }): Promise<string> {
  const db = getFirestoreInstance();
  const cleanEmail = params.email.trim().toLowerCase();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPasswordPBKDF2(params.newPassword, salt);
  const nowIso = new Date().toISOString();

  const [usersByEmail, superusersByEmail, agentsByEmail] = await Promise.all([
    db.collection('users').where('email', '==', cleanEmail).get(),
    db.collection('superusers').where('email', '==', cleanEmail).get(),
    db.collection('support_agents').where('email', '==', cleanEmail).get(),
  ]);

  let resolvedUid = params.uid || '';
  const batch = db.batch();

  for (const d of usersByEmail.docs) {
    if (!resolvedUid) resolvedUid = d.id;
    batch.set(d.ref, {
      passwordHash,
      salt,
      mustChangePassword: false,
      requer_alteracao_senha: false,
      senha_temporaria: FieldValue.delete(),
      senha: FieldValue.delete(),
      password: FieldValue.delete(),
      passwordLastChangedAt: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  for (const d of superusersByEmail.docs) {
    if (!resolvedUid) resolvedUid = d.id;
    batch.set(d.ref, { passwordHash, salt, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  for (const d of agentsByEmail.docs) {
    batch.set(d.ref, { must_reset_password: false, updated_at: nowIso }, { merge: true });
  }

  if (usersByEmail.empty && superusersByEmail.empty) {
    throw new Error('Conta não encontrada para reposição.');
  }
  await batch.commit();

  if (resolvedUid) {
    await revokeUserSessions(resolvedUid).catch(() => {});
    invalidateAuthResolutionCache(resolvedUid);
  }
  invalidateAuthResolutionCache(cleanEmail);

  await recordAuditLog({
    actor_id: resolvedUid || cleanEmail,
    actor_email: cleanEmail,
    actor_role: 'self_service',
    action: 'password_reset',
    entity: 'User',
    entity_id: resolvedUid || cleanEmail,
    tenant_id: 'system',
    metadata: { method: 'otp' },
  }).catch(() => {});

  return resolvedUid;
}

export async function completePasswordReset(params: {
  email?: string;
  codeOrOtp: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ ok: boolean; status: number; email?: string; message?: string; error?: string }> {
  const email = String(params.email || '').trim().toLowerCase();
  const code = extractResetCode(params.codeOrOtp);
  const newPassword = String(params.newPassword || '');

  if (!email) return { ok: false, status: 400, error: 'Introduza o endereço de e-mail para validar o código.' };
  if (!code || !newPassword) return { ok: false, status: 400, error: 'Código de reposição e nova palavra-passe são obrigatórios.' };
  if (newPassword !== String(params.confirmPassword || '')) {
    return { ok: false, status: 400, error: 'A confirmação da nova palavra-passe não coincide.' };
  }
  const policy = validatePasswordPolicy(newPassword, email);
  if (!policy.valid) {
    return { ok: false, status: 400, error: policy.errors[0] || 'A nova palavra-passe não cumpre os requisitos de segurança.' };
  }

  const db = getFirestoreInstance();
  const ref = db.collection('password_reset_otps').doc(email);
  const otpDoc = await ref.get().catch(() => null);
  if (!otpDoc || !otpDoc.exists) {
    return { ok: false, status: 400, error: 'Nenhum pedido de reposição ativo para este e-mail. Solicite um novo código.' };
  }
  const data = otpDoc.data() || {};

  if (Date.now() > Number(data.expiresAt || 0)) {
    await ref.delete().catch(() => {});
    return { ok: false, status: 400, error: 'O código de verificação expirou. Solicite um novo.' };
  }

  if (!timingSafeCompare(String(data.otpHash || ''), hashOtp(code, String(data.otpSalt || '')))) {
    const attempts = Number(data.attempts || 0) + 1;
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await ref.delete().catch(() => {});
      return { ok: false, status: 400, error: 'Demasiadas tentativas inválidas. O código foi cancelado por segurança. Solicite um novo.' };
    }
    await ref.update({ attempts }).catch(() => {});
    return { ok: false, status: 400, error: `Código incorreto. Restam ${MAX_OTP_ATTEMPTS - attempts} tentativas.` };
  }

  // Consumir o código antes de aplicar: garante uso único mesmo com pedidos concorrentes.
  const consumed = await db.runTransaction(async (tx: any) => {
    const fresh = await tx.get(ref);
    if (!fresh.exists) return false;
    tx.delete(ref);
    return true;
  }).catch(() => false);
  if (!consumed) {
    return { ok: false, status: 400, error: 'Este código já foi utilizado. Solicite um novo.' };
  }

  let uid = '';
  try {
    uid = await applyResetPassword({ email, uid: String(data.uid || ''), newPassword });
  } catch (err: any) {
    return { ok: false, status: 400, error: err?.message || 'Não foi possível redefinir a palavra-passe.' };
  }
  logSecurityEvent('INFO', 'password_reset_otp_success', { email, uid: uid || undefined });

  return { ok: true, status: 200, email, message: 'Palavra-passe redefinida com sucesso. Já pode iniciar sessão.' };
}
