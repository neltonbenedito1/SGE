/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Serviço Backend de Reposição de Palavra-Passe via Firebase Authentication (SysEdu)
 * - Envia e-mails reais de reposição pelo backend do Firebase (`accounts:sendOobCode` / `PASSWORD_RESET`)
 * - Suporta conclusão via `oobCode` (código ou URL enviada pelo Firebase) e via OTP 6 dígitos quando há SMTP externo ativo
 * - Mantém hashes PBKDF2-SHA512 e flags de primeiro acesso sincronizados no Firestore e revoga sessões antigas
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdminInstance, getFirestoreInstance, invalidateAuthResolutionCache } from '../middleware/auth';
import {
  hashPasswordPBKDF2,
  timingSafeCompare,
  revokeUserSessions,
} from '../security/authManager';
import { validatePasswordPolicy } from '../../src/shared/passwordPolicy';
import { logSecurityEvent } from '../security/logger';
import { recordAuditLog } from '../security/audit';
import { enqueueJob } from './asyncJobQueue';
import {
  DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
  DEFAULT_PLATFORM_EMAIL_SERVER_ID,
  DEFAULT_PLATFORM_SENDER_EMAIL,
  resolvePlatformEmailSender,
  resolveEffectiveSmtpTransport,
} from '../../src/shared/emailDefaults';

const OTP_TTL_MS = 15 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

function loadFirebaseWebConfig(): { apiKey: string; authDomain?: string; projectId?: string } {
  let apiKey = process.env.FIREBASE_API_KEY || '';
  let authDomain = process.env.FIREBASE_AUTH_DOMAIN || '';
  let projectId = process.env.FIREBASE_PROJECT_ID || '';

  try {
    const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (!apiKey && cfg.apiKey) apiKey = String(cfg.apiKey);
      if (!authDomain && cfg.authDomain) authDomain = String(cfg.authDomain);
      if (!projectId && cfg.projectId) projectId = String(cfg.projectId);
    }
  } catch {
    // Non-fatal fallback to env vars
  }

  return { apiKey, authDomain, projectId };
}

export function extractFirebaseOobCode(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';

  // Permite ao utilizador colar o link completo recebido por e-mail ou apenas o parâmetro oobCode
  if (trimmed.includes('oobCode=')) {
    try {
      const url = new URL(trimmed.startsWith('http') ? trimmed : `https://sysedu.local/?${trimmed.replace(/^\?/, '')}`);
      const param = url.searchParams.get('oobCode');
      if (param) return param.trim();
    } catch {
      const match = trimmed.match(/[?&]oobCode=([^&\s]+)/);
      if (match?.[1]) {
        try {
          return decodeURIComponent(match[1]).trim();
        } catch {
          return match[1].trim();
        }
      }
    }
  }

  return trimmed;
}

export function translateIdentityToolkitResetError(code: string): string {
  const upper = String(code || '').toUpperCase();
  if (upper.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
    return 'Demasiadas solicitações de reposição em pouco tempo. Aguarde alguns minutos e tente novamente.';
  }
  if (upper.includes('EXPIRED_OOB_CODE')) {
    return 'O código/link de reposição do Firebase expirou. Solicite um novo e-mail de reposição.';
  }
  if (upper.includes('INVALID_OOB_CODE')) {
    return 'Código de reposição inválido ou já utilizado. Verifique o e-mail enviado pelo Firebase ou solicite um novo.';
  }
  if (upper.includes('USER_DISABLED')) {
    return 'Esta conta encontra-se suspensa ou desativada.';
  }
  if (upper.includes('WEAK_PASSWORD')) {
    return 'A nova palavra-passe não cumpre os requisitos mínimos de segurança.';
  }
  if (upper.includes('EMAIL_NOT_FOUND')) {
    return 'Conta não cadastrada no Firebase Authentication.';
  }
  if (upper.includes('INVALID_EMAIL')) {
    return 'Endereço de e-mail inválido.';
  }
  return 'Não foi possível concluir a operação no Firebase Authentication.';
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

  try {
    const admin = getFirebaseAdminInstance();
    const fbUser = await getAuth(admin).getUserByEmail(cleanEmail);
    if (fbUser) {
      exists = true;
      uid = fbUser.uid;
      if (fbUser.disabled) disabled = true;
    }
  } catch {
    // Non-fatal if admin credentials are not configured on Starter Tier
  }

  const collectionsToCheck = ['users', 'superusers', 'support_agents', 'docentes'] as const;
  for (const colName of collectionsToCheck) {
    try {
      const snap = await db.collection(colName).where('email', '==', cleanEmail).limit(3).get();
      if (!snap.empty) {
        exists = true;
        const activeDoc = snap.docs.find((d: any) => {
          const data = d.data() || {};
          return data.ativo !== false && data.estado !== 'suspenso' && data.estado !== 'inactivo';
        });
        const chosen = activeDoc || snap.docs[0];
        const data = chosen.data() || {};
        if (!uid) uid = String(data.uid || chosen.id);
        if (data.tenant_id || data.tenantId) {
          tenantId = String(data.tenant_id || data.tenantId);
        }
        if (snap.docs.every((d: any) => {
          const item = d.data() || {};
          return item.ativo === false || item.estado === 'suspenso' || item.estado === 'inactivo';
        })) {
          disabled = true;
        }
        break;
      }
    } catch {
      // Continue checking remaining collections
    }
  }

  return { exists, disabled, uid, tenantId };
}

async function ensureFirebaseAuthUserProvisioned(cleanEmail: string, apiKey: string): Promise<string | null> {
  const bootstrapPassword = `Syse_${crypto.randomBytes(16).toString('hex')}!A1`;

  try {
    const admin = getFirebaseAdminInstance();
    const auth = getAuth(admin);
    try {
      const existing = await auth.getUserByEmail(cleanEmail);
      return existing.uid;
    } catch {
      const created = await auth.createUser({
        email: cleanEmail,
        password: bootstrapPassword,
      });
      return created.uid;
    }
  } catch {
    // Starter Tier fallback via Identity Toolkit REST signUp
  }

  if (!apiKey) return null;

  try {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        password: bootstrapPassword,
        returnSecureToken: false,
      }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.localId) {
      return String(data.localId);
    }
  } catch {
    // Non-fatal
  }
  return null;
}

async function hasConfiguredExternalSmtp(): Promise<{
  available: boolean;
  smtpConfig?: Record<string, any>;
}> {
  if (process.env.EMAIL_MODE === 'noreplay' || process.env.EMAIL_MODE === 'simulation') {
    return { available: false };
  }
  const envHost = (process.env.SMTP_HOST || '').trim();
  if (envHost && envHost.toLowerCase() !== DEFAULT_PLATFORM_EMAIL_SERVER_ID && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const sender = resolvePlatformEmailSender(undefined, process.env.SMTP_FROM || process.env.SMTP_USER, process.env.SMTP_SENDER_NAME);
    return {
      available: true,
      smtpConfig: {
        host: envHost,
        port: Number(process.env.SMTP_PORT) || 587,
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
        sender_email: sender.senderEmail,
        sender_name: sender.senderName,
        status: 'ativo',
      },
    };
  }

  try {
    const db = getFirestoreInstance();
    const globalSmtp = await db.collection('smtp_configs').doc('system_global').get();
    if (globalSmtp.exists) {
      const d = globalSmtp.data() || {};
      const transport = resolveEffectiveSmtpTransport(d, process.env);
      if (transport.mode === 'smtp') {
        return { available: true, smtpConfig: d };
      }
    }
  } catch {
    // Ignore if unavailable
  }

  return { available: false };
}

export async function requestFirebasePasswordReset(email: string): Promise<{
  ok: boolean;
  status: number;
  message?: string;
  error?: string;
  firebaseEmailSent?: boolean;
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
    return {
      ok: false,
      status: 404,
      error: 'Conta não cadastrada no sistema. Apenas contas registadas podem redefinir a palavra-passe.',
    };
  }
  if (account.disabled) {
    return {
      ok: false,
      status: 403,
      error: 'Esta conta encontra-se desativada ou suspensa. Contacte a administração.',
    };
  }

  const { apiKey } = loadFirebaseWebConfig();
  if (!apiKey) {
    return {
      ok: false,
      status: 500,
      error: 'Configuração da chave Firebase indisponível no servidor para envio do e-mail de reposição.',
    };
  }

  const sendOobRequest = async () => {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestType: 'PASSWORD_RESET',
        email: cleanEmail,
      }),
    });
    const data: any = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  };

  let oobResult = await sendOobRequest();

  // Se o utilizador existia apenas no Firestore (ex: criado por importação/seed), provisiona no Firebase Auth e reenvia
  const errCode = String(oobResult.data?.error?.message || '');
  if (!oobResult.ok && errCode.includes('EMAIL_NOT_FOUND')) {
    const provisionedUid = await ensureFirebaseAuthUserProvisioned(cleanEmail, apiKey);
    if (provisionedUid && !account.uid) {
      account.uid = provisionedUid;
    }
    oobResult = await sendOobRequest();
  }

  if (!oobResult.ok) {
    const finalErrCode = String(oobResult.data?.error?.message || '');
    const translated = translateIdentityToolkitResetError(finalErrCode);
    const statusCode = finalErrCode.includes('TOO_MANY_ATTEMPTS') ? 429 : 400;
    logSecurityEvent('WARN', 'firebase_password_reset_send_failed', {
      email: cleanEmail,
      firebaseError: finalErrCode,
    });
    return { ok: false, status: statusCode, error: translated };
  }

  // Opcionalmente envia também código OTP numérico apenas se existir servidor SMTP externo real (não-noreplay)
  let otpEmailSent = false;
  let emailJobId: string | null = null;
  try {
    const extSmtp = await hasConfiguredExternalSmtp();
    if (extSmtp.available && extSmtp.smtpConfig) {
      const db = getFirestoreInstance();
      const otp = crypto.randomInt(100000, 1000000).toString();
      await db.collection('password_reset_otps').doc(cleanEmail).set({
        email: cleanEmail,
        otp,
        uid: account.uid || '',
        expiresAt: Date.now() + OTP_TTL_MS,
        attempts: 0,
        delivery: 'external_smtp',
        createdAt: new Date().toISOString(),
      });

      const resolvedSender = resolvePlatformEmailSender(
        extSmtp.smtpConfig,
        process.env.SMTP_FROM || process.env.SMTP_USER,
        process.env.SMTP_SENDER_NAME
      );
      const { job } = await enqueueJob({
        tenantId: account.tenantId || 'system',
        type: 'email_send',
        title: `Envio de código de reposição para ${cleanEmail}`,
        idempotencyKey: `otp:${cleanEmail}:${otp}`,
        payload: {
          to: cleanEmail,
          subject: `Código de Recuperação de Palavra-Passe - ${DEFAULT_PLATFORM_EMAIL_IDENTIFIER}`,
          body: `O seu código de verificação para redefinição de palavra-passe no SysEdu é: ${otp}. Válido por 15 minutos.`,
          smtpConfig: extSmtp.smtpConfig,
        },
        createdBy: account.uid || 'forgot_password',
      });
      emailJobId = job.id;
      otpEmailSent = true;
    }
  } catch (smtpErr: any) {
    console.warn('[Firebase Password Reset External SMTP Note]:', smtpErr?.message || smtpErr);
  }

  logSecurityEvent('INFO', 'firebase_password_reset_email_sent', {
    email: cleanEmail,
    uid: account.uid || undefined,
    otpEmailSent,
  });

  return {
    ok: true,
    status: 200,
    firebaseEmailSent: true,
    otpEmailSent,
    server: 'firebase_auth',
    identifier: DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
    jobId: emailJobId,
    message:
      'E-mail de reposição enviado pelo Firebase Authentication para o seu endereço institucional. Siga o link enviado ou cole o código (oobCode) para definir a nova palavra-passe.',
  };
}

async function syncResetPasswordToFirestore(params: {
  email: string;
  uid?: string;
  newPassword: string;
  method: 'firebase_oob_code' | 'otp';
}): Promise<string> {
  const db = getFirestoreInstance();
  const cleanEmail = params.email.trim().toLowerCase();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPasswordPBKDF2(params.newPassword, salt);
  const nowIso = new Date().toISOString();

  let resolvedUid = params.uid || '';

  if (resolvedUid) {
    await db.collection('users').doc(resolvedUid).set(
      {
        passwordHash,
        salt,
        mustChangePassword: false,
        requer_alteracao_senha: false,
        senha_temporaria: FieldValue.delete(),
        senha: FieldValue.delete(),
        password: FieldValue.delete(),
        passwordLastChangedAt: nowIso,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    ).catch(() => {});
  }

  const [usersByEmail, superusersByEmail, agentsByEmail] = await Promise.all([
    db.collection('users').where('email', '==', cleanEmail).get().catch(() => null),
    db.collection('superusers').where('email', '==', cleanEmail).get().catch(() => null),
    db.collection('support_agents').where('email', '==', cleanEmail).get().catch(() => null),
  ]);

  const batch = db.batch();
  let hasWrites = false;

  if (usersByEmail && !usersByEmail.empty) {
    for (const d of usersByEmail.docs) {
      if (!resolvedUid) resolvedUid = d.id;
      batch.set(
        d.ref,
        {
          passwordHash,
          salt,
          mustChangePassword: false,
          requer_alteracao_senha: false,
          senha_temporaria: FieldValue.delete(),
          senha: FieldValue.delete(),
          password: FieldValue.delete(),
          passwordLastChangedAt: nowIso,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      hasWrites = true;
    }
  }

  if (superusersByEmail && !superusersByEmail.empty) {
    for (const d of superusersByEmail.docs) {
      if (!resolvedUid) resolvedUid = d.id;
      batch.set(
        d.ref,
        {
          passwordHash,
          salt,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      hasWrites = true;
    }
  }

  if (agentsByEmail && !agentsByEmail.empty) {
    for (const d of agentsByEmail.docs) {
      batch.set(
        d.ref,
        {
          must_reset_password: false,
          updated_at: nowIso,
        },
        { merge: true }
      );
      hasWrites = true;
    }
  }

  if (hasWrites) {
    await batch.commit().catch(() => {});
  }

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
    metadata: { method: params.method },
  }).catch(() => {});

  return resolvedUid;
}

export async function completeFirebasePasswordReset(params: {
  email?: string;
  codeOrOtp: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ ok: boolean; status: number; email?: string; message?: string; error?: string }> {
  const rawEmail = String(params.email || '').trim().toLowerCase();
  const code = extractFirebaseOobCode(params.codeOrOtp);
  const newPassword = String(params.newPassword || '');
  const confirmPassword = String(params.confirmPassword || '');

  if (!code || !newPassword) {
    return {
      ok: false,
      status: 400,
      error: 'Código/link de reposição do Firebase e nova palavra-passe são obrigatórios.',
    };
  }
  if (newPassword !== confirmPassword) {
    return {
      ok: false,
      status: 400,
      error: 'A confirmação da nova palavra-passe não coincide.',
    };
  }

  const policy = validatePasswordPolicy(newPassword, rawEmail || undefined);
  if (!policy.valid) {
    return {
      ok: false,
      status: 400,
      error: policy.errors[0] || 'A nova palavra-passe não cumpre os requisitos de segurança.',
    };
  }

  const db = getFirestoreInstance();
  const { apiKey } = loadFirebaseWebConfig();

  // Caminho 1: OTP de 6 dígitos quando emitido por SMTP externo
  if (/^\d{6}$/.test(code)) {
    if (!rawEmail) {
      return { ok: false, status: 400, error: 'Introduza o endereço de e-mail para validar o código OTP.' };
    }

    const otpDoc = await db.collection('password_reset_otps').doc(rawEmail).get().catch(() => null);
    if (!otpDoc || !otpDoc.exists) {
      return {
        ok: false,
        status: 400,
        error: 'Nenhum pedido OTP ativo para este e-mail. Utilize o link/código enviado pelo Firebase Authentication ou solicite novamente.',
      };
    }

    const otpData = otpDoc.data()!;
    if (Date.now() > Number(otpData.expiresAt || 0)) {
      await db.collection('password_reset_otps').doc(rawEmail).delete().catch(() => {});
      return { ok: false, status: 400, error: 'O código de verificação expirou. Solicite um novo e-mail de reposição.' };
    }

    if (!timingSafeCompare(String(otpData.otp || '').trim(), code)) {
      const attempts = Number(otpData.attempts || 0) + 1;
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await db.collection('password_reset_otps').doc(rawEmail).delete().catch(() => {});
        return {
          ok: false,
          status: 400,
          error: 'Demasiadas tentativas inválidas. O código foi cancelado por segurança. Solicite um novo.',
        };
      }
      await db.collection('password_reset_otps').doc(rawEmail).update({ attempts }).catch(() => {});
      return { ok: false, status: 400, error: `Código incorreto. Restam ${MAX_OTP_ATTEMPTS - attempts} tentativas.` };
    }

    let uid = String(otpData.uid || '');
    try {
      const auth = getAuth(getFirebaseAdminInstance());
      if (!uid) {
        const fbUser = await auth.getUserByEmail(rawEmail);
        uid = fbUser.uid;
      }
      await auth.updateUser(uid, { password: newPassword });
      await auth.revokeRefreshTokens(uid).catch(() => {});
    } catch (adminErr: any) {
      return {
        ok: false,
        status: 400,
        error: 'Para concluir com este ambiente Firebase, utilize o código/link enviado diretamente pelo e-mail do Firebase Authentication.',
      };
    }

    await syncResetPasswordToFirestore({ email: rawEmail, uid, newPassword, method: 'otp' });
    await db.collection('password_reset_otps').doc(rawEmail).delete().catch(() => {});
    logSecurityEvent('INFO', 'password_reset_otp_success', { email: rawEmail, uid });

    return {
      ok: true,
      status: 200,
      email: rawEmail,
      message: 'Palavra-passe alterada com sucesso no Firebase Authentication. Já pode iniciar sessão.',
    };
  }

  // Caminho 2: Código `oobCode` oficial do Firebase Authentication (`accounts:resetPassword`)
  if (!apiKey) {
    return { ok: false, status: 500, error: 'Configuração Firebase indisponível para validar o código de reposição.' };
  }

  const resetRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      oobCode: code,
      newPassword,
    }),
  });
  const resetData: any = await resetRes.json().catch(() => ({}));

  if (!resetRes.ok || !resetData?.email) {
    const firebaseCode = String(resetData?.error?.message || '');
    return {
      ok: false,
      status: 400,
      error: translateIdentityToolkitResetError(firebaseCode),
    };
  }

  const verifiedEmail = String(resetData.email).trim().toLowerCase();
  if (rawEmail && rawEmail !== verifiedEmail) {
    return {
      ok: false,
      status: 400,
      error: 'O código de reposição pertence a outro endereço de e-mail institucional.',
    };
  }

  let uid = '';
  try {
    const auth = getAuth(getFirebaseAdminInstance());
    const fbUser = await auth.getUserByEmail(verifiedEmail);
    uid = fbUser.uid;
    await auth.revokeRefreshTokens(uid).catch(() => {});
  } catch {
    // Starter Tier fallback: resolve uid from Firestore
  }

  await syncResetPasswordToFirestore({
    email: verifiedEmail,
    uid,
    newPassword,
    method: 'firebase_oob_code',
  });

  if (DEFAULT_PLATFORM_SENDER_EMAIL) {
    logSecurityEvent('INFO', 'password_reset_firebase_oob_success', { email: verifiedEmail, uid: uid || undefined });
  }

  return {
    ok: true,
    status: 200,
    email: verifiedEmail,
    message: 'Palavra-passe redefinida com sucesso no Firebase Authentication. Já pode iniciar sessão.',
  };
}
