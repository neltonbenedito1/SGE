/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configuração padrão do servidor de e-mail da plataforma SysEdu.
 * Define o servidor "noreplay" com identificador "SysEdu" ativo por padrão
 * em toda a plataforma (Frontend, Express, Workers e Cloudflare Worker).
 */

export const DEFAULT_PLATFORM_EMAIL_SERVER_ID = 'noreplay';
export const DEFAULT_PLATFORM_EMAIL_IDENTIFIER = 'SysEdu';
export const DEFAULT_PLATFORM_SENDER_EMAIL = 'noreplay@sysedu.edu.mz';
export const DEFAULT_PLATFORM_SMTP_HOST = 'noreplay';

export interface PlatformSmtpDefaults {
  id: string;
  tenant_id: string;
  smtp_type: 'manual' | 'gmail';
  host: string;
  port: number;
  user: string;
  pass: string;
  secure: boolean;
  sender_email: string;
  sender_name: string;
  server_identifier: string;
  status: 'ativo' | 'inativo';
  is_platform_default?: boolean;
}

export const DEFAULT_PLATFORM_SMTP_CONFIG: PlatformSmtpDefaults = {
  id: 'system_global',
  tenant_id: 'system',
  smtp_type: 'manual',
  host: DEFAULT_PLATFORM_SMTP_HOST,
  port: 587,
  user: DEFAULT_PLATFORM_SENDER_EMAIL,
  pass: '',
  secure: false,
  sender_email: DEFAULT_PLATFORM_SENDER_EMAIL,
  sender_name: DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
  server_identifier: DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
  status: 'ativo',
  is_platform_default: true,
};

/**
 * Resolve o remetente e servidor efetivo garantindo que, quando nenhuma conta
 * personalizada estiver ativa, o servidor padrão "noreplay" com identificador
 * "SysEdu" permanece ativo e pronto para envio.
 */
export function resolvePlatformEmailSender(
  smtpConfig?: Record<string, any> | null,
  envSenderEmail?: string,
  envSenderName?: string
): {
  server: string;
  identifier: string;
  senderEmail: string;
  senderName: string;
  formattedFrom: string;
  isDefaultNoreplay: boolean;
} {
  const customEmail = typeof smtpConfig?.sender_email === 'string' ? smtpConfig.sender_email.trim() : '';
  const customUser = typeof smtpConfig?.user === 'string' ? smtpConfig.user.trim() : '';
  const customName = typeof smtpConfig?.sender_name === 'string' ? smtpConfig.sender_name.trim() : '';
  const customHost = typeof smtpConfig?.host === 'string' ? smtpConfig.host.trim() : '';

  const senderEmail =
    customEmail ||
    (customUser.includes('@') ? customUser : '') ||
    (envSenderEmail ? envSenderEmail.trim() : '') ||
    DEFAULT_PLATFORM_SENDER_EMAIL;

  const senderName =
    customName ||
    (envSenderName ? envSenderName.trim() : '') ||
    DEFAULT_PLATFORM_EMAIL_IDENTIFIER;

  const server =
    customHost ||
    DEFAULT_PLATFORM_EMAIL_SERVER_ID;

  const isDefaultNoreplay =
    server.toLowerCase() === 'noreplay' ||
    senderEmail.toLowerCase() === DEFAULT_PLATFORM_SENDER_EMAIL;

  return {
    server,
    identifier: senderName,
    senderEmail,
    senderName,
    formattedFrom: `"${senderName}" <${senderEmail}>`,
    isDefaultNoreplay,
  };
}

export type EffectiveEmailTransportMode = 'smtp' | 'gmail_oauth' | 'noreplay';

export interface ResolvedSmtpTransport {
  mode: EffectiveEmailTransportMode;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  gmailToken: string;
  senderEmail: string;
  senderName: string;
  formattedFrom: string;
  isGmail: boolean;
  reason: string;
}

/**
 * Resolve o modo de transporte real de e-mail com validação rigorosa de credenciais.
 * Impede invocar Nodemailer com `user` ou `pass` vazios (causa raiz de `Missing credentials for "PLAIN"`),
 * redirecionando automaticamente para Gmail OAuth (se houver token) ou para o servidor padrão "noreplay" (SysEdu).
 */
export function resolveEffectiveSmtpTransport(
  smtpConfig?: Record<string, any> | null,
  env: Record<string, string | undefined> = {}
): ResolvedSmtpTransport {
  const envHost = (env.SMTP_HOST || '').trim();
  const envUser = (env.SMTP_USER || '').trim();
  const envPass = (env.SMTP_PASS || '').trim();
  const envFrom = (env.SMTP_FROM || envUser).trim();
  const envSenderName = (env.SMTP_SENDER_NAME || '').trim();
  const envEmailMode = (env.EMAIL_MODE || '').trim().toLowerCase();

  const resolvedSender = resolvePlatformEmailSender(smtpConfig, envFrom, envSenderName);
  const rawConfigHost = typeof smtpConfig?.host === 'string' ? smtpConfig.host.trim() : '';
  const isConfigExplicitNoreplay = rawConfigHost.toLowerCase() === DEFAULT_PLATFORM_EMAIL_SERVER_ID;
  const host = (isConfigExplicitNoreplay ? envHost : rawConfigHost || envHost).trim();
  const port = Number(smtpConfig?.port) || Number(env.SMTP_PORT) || 587;
  const secure = smtpConfig?.secure === true || port === 465 || env.SMTP_SECURE === 'true';

  const user = (typeof smtpConfig?.user === 'string' && smtpConfig.user.trim()) || envUser;
  const pass = (typeof smtpConfig?.pass === 'string' && smtpConfig.pass.trim()) || envPass;
  const gmailToken = typeof smtpConfig?.gmail_token === 'string' ? smtpConfig.gmail_token.trim() : '';

  const isGmail =
    smtpConfig?.smtp_type === 'gmail' ||
    host.toLowerCase().includes('gmail');

  const isInactive = smtpConfig?.status === 'inativo';
  const isInternalNoreplayHost =
    !host || host.toLowerCase() === DEFAULT_PLATFORM_EMAIL_SERVER_ID;

  if (envEmailMode === 'noreplay' || envEmailMode === 'simulation') {
    return {
      mode: 'noreplay',
      host: DEFAULT_PLATFORM_EMAIL_SERVER_ID,
      port,
      secure,
      user,
      pass: '',
      gmailToken: '',
      senderEmail: resolvedSender.senderEmail,
      senderName: resolvedSender.senderName,
      formattedFrom: resolvedSender.formattedFrom,
      isGmail: false,
      reason: `env_email_mode_${envEmailMode}`,
    };
  }

  if (isInactive) {
    return {
      mode: 'noreplay',
      host: DEFAULT_PLATFORM_EMAIL_SERVER_ID,
      port,
      secure,
      user,
      pass: '',
      gmailToken: '',
      senderEmail: resolvedSender.senderEmail,
      senderName: resolvedSender.senderName,
      formattedFrom: resolvedSender.formattedFrom,
      isGmail: false,
      reason: 'smtp_config_inactive',
    };
  }

  // SMTP autenticado real exige host externo válido (ou Gmail) E credenciais não vazias (`user` + `pass`)
  if ((!isInternalNoreplayHost || isGmail) && user && pass) {
    return {
      mode: 'smtp',
      host: host || 'smtp.gmail.com',
      port,
      secure,
      user,
      pass,
      gmailToken,
      senderEmail: resolvedSender.senderEmail,
      senderName: resolvedSender.senderName,
      formattedFrom: resolvedSender.formattedFrom,
      isGmail,
      reason: 'valid_smtp_credentials',
    };
  }

  // Gmail OAuth sem App Password: usa Gmail REST API com token OAuth em vez de Nodemailer PLAIN
  if (isGmail && gmailToken) {
    return {
      mode: 'gmail_oauth',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: user || resolvedSender.senderEmail,
      pass: '',
      gmailToken,
      senderEmail: resolvedSender.senderEmail,
      senderName: resolvedSender.senderName,
      formattedFrom: resolvedSender.formattedFrom,
      isGmail: true,
      reason: 'gmail_oauth_token',
    };
  }

  return {
    mode: 'noreplay',
    host: DEFAULT_PLATFORM_EMAIL_SERVER_ID,
    port,
    secure,
    user,
    pass: '',
    gmailToken: '',
    senderEmail: resolvedSender.senderEmail,
    senderName: resolvedSender.senderName,
    formattedFrom: resolvedSender.formattedFrom,
    isGmail: false,
    reason: isInternalNoreplayHost ? 'default_noreplay' : 'missing_smtp_credentials',
  };
}

export function isSmtpCredentialsError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const code = String((err as any)?.code || '').toUpperCase();
  return (
    code === 'EAUTH' ||
    msg.includes('missing credentials') ||
    msg.includes('username and password not accepted') ||
    msg.includes('invalid login') ||
    msg.includes('authentication failed')
  );
}

export function buildRfc2822RawEmailBase64Url(params: {
  fromName: string;
  fromEmail: string;
  to: string;
  subject: string;
  body: string;
}): string {
  const safeFromName = params.fromName.replace(/[\r\n"]/g, '');
  const encodeHeaderUtf8 = (val: string) => {
    const bytes = new TextEncoder().encode(val);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return `=?UTF-8?B?${btoa(bin)}?=`;
  };
  const encodedFromName = /[^\x20-\x7E]/.test(safeFromName) ? encodeHeaderUtf8(safeFromName) : `"${safeFromName}"`;
  const encodedSubject = encodeHeaderUtf8(params.subject);

  const lines = [
    `From: ${encodedFromName} <${params.fromEmail}>`,
    `To: ${params.to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
  ];
  const bodyBytes = new TextEncoder().encode(params.body);
  let bodyBin = '';
  for (const b of bodyBytes) bodyBin += String.fromCharCode(b);
  const fullMessage = lines.join('\r\n') + btoa(bodyBin);
  const fullBytes = new TextEncoder().encode(fullMessage);
  let fullBin = '';
  for (const b of fullBytes) fullBin += String.fromCharCode(b);
  return btoa(fullBin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

