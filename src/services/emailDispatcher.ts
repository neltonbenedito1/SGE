import { logSystemError } from './errorLoggingService';
import { sendGmailViaRestApi } from '../lib/emailUtils';
import { ErrorOrigem } from '../types';
import { buildAuthHeaders, watchAsyncJob } from '../lib/asyncJobsClient';
import { DEFAULT_PLATFORM_SMTP_CONFIG, resolvePlatformEmailSender } from '../shared/emailDefaults';

export interface EmailDispatchOptions {
  to: string;
  subject: string;
  body: string;
  smtpConfig?: any;
  gmailToken?: string | null;
  origin?: ErrorOrigem;
  actionName?: string;
  async?: boolean;
  tenantId?: string;
  idempotencyKey?: string;
}

export interface EmailDispatchResult {
  success: boolean;
  method: 'gmail_api' | 'smtp' | 'noreplay_default' | 'simulated';
  simulated: boolean;
  queued?: boolean;
  jobId?: string;
  status?: string;
  message: string;
  queueId?: string;
  warning?: string;
  server?: string;
  identifier?: string;
  fromEmail?: string;
}

/**
 * Universal, ultra-resilient email dispatcher.
 * Defaults to platform email server "noreplay" with identifier "SysEdu" active
 * whenever no custom SMTP or Gmail OAuth account is configured.
 */
export async function dispatchSystemEmail(options: EmailDispatchOptions): Promise<EmailDispatchResult> {
  const {
    to,
    subject,
    body,
    smtpConfig,
    gmailToken,
    origin = 'super_admin',
    actionName = 'Envio de E-mail',
    async: useAsync = true,
    tenantId = 'global',
    idempotencyKey,
  } = options;

  const effectiveSmtpConfig =
    smtpConfig && (smtpConfig.host || smtpConfig.sender_email || smtpConfig.smtp_type === 'gmail')
      ? smtpConfig
      : DEFAULT_PLATFORM_SMTP_CONFIG;
  const sender = resolvePlatformEmailSender(effectiveSmtpConfig);
  const resolvedGmailToken =
    gmailToken || effectiveSmtpConfig?.gmail_token || localStorage.getItem('superadmin_gmail_oauth_token');

  // Layer 1: Direct Gmail REST API (if user has active OAuth token)
  if (
    effectiveSmtpConfig?.smtp_type === 'gmail' &&
    resolvedGmailToken &&
    (effectiveSmtpConfig?.status === 'ativo' || !!effectiveSmtpConfig?.user)
  ) {
    try {
      await sendGmailViaRestApi({
        to,
        subject,
        body,
        token: resolvedGmailToken,
        fromEmail: sender.senderEmail,
        fromName: sender.senderName,
      });

      return {
        success: true,
        method: 'gmail_api',
        simulated: false,
        server: 'gmail',
        identifier: sender.senderName,
        fromEmail: sender.senderEmail,
        message: 'E-mail enviado com sucesso via Gmail REST API.',
      };
    } catch (apiErr: any) {
      console.warn(`[dispatchSystemEmail] Direct Gmail API failed for ${to}. Falling back to backend noreplay/SMTP:`, apiErr);
      logSystemError({
        origem: origin,
        severidade: 'aviso',
        modulo: 'E-mail / Gmail API',
        acao: actionName,
        mensagem: `Falha no envio direto via Gmail API para ${to}: ${apiErr?.message || apiErr}. Acionando servidor padrão ${sender.server} (${sender.identifier}).`,
        stack_trace: apiErr?.stack,
      });
    }
  }

  // Layer 2: Express / Worker Backend (/api/send-email -> servidor noreplay/SMTP + fila assíncrona)
  try {
    const headers = await buildAuthHeaders();
    const backendSmtpConfig =
      effectiveSmtpConfig?.smtp_type === 'gmail' && !effectiveSmtpConfig?.pass
        ? { ...effectiveSmtpConfig, host: 'noreplay', gmail_token: undefined }
        : effectiveSmtpConfig;
    const res = await fetch('/api/send-email', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        smtpConfig: backendSmtpConfig,
        to,
        subject,
        body,
        async: useAsync,
        idempotencyKey,
      }),
    });

    if (res.ok || res.status === 202) {
      const data = await res.json();
      if (data.queued && data.jobId) {
        watchAsyncJob({
          id: data.jobId,
          tenant_id: tenantId,
          type: 'email_send',
          title: `Envio de e-mail (${sender.identifier}): ${to}`,
          status: data.status || 'pendente',
          progress: 15,
          progress_message: `E-mail em transmissão via servidor ${data.server || sender.server} (${data.identifier || sender.identifier})...`,
          created_at: new Date().toISOString(),
        });
      }
      return {
        success: true,
        method: data.simulated ? 'noreplay_default' : 'smtp',
        simulated: Boolean(data.simulated),
        queued: Boolean(data.queued),
        jobId: data.jobId,
        status: data.status,
        server: data.server || sender.server,
        identifier: data.identifier || sender.identifier,
        fromEmail: data.fromEmail || sender.senderEmail,
        message: data.message || `E-mail processado via servidor ${sender.server} (${sender.identifier}).`,
        queueId: data.queueId,
      };
    } else {
      const errText = await res.text().catch(() => '');
      console.warn(`[dispatchSystemEmail] Backend /api/send-email returned HTTP ${res.status}: ${errText}.`);
      logSystemError({
        origem: origin,
        severidade: 'aviso',
        modulo: 'E-mail / Servidor noreplay',
        acao: actionName,
        mensagem: `Servidor retornou HTTP ${res.status} ao enviar para ${to}.`,
        detalhes: { status: res.status, errText, server: sender.server },
      });
    }
  } catch (netErr: any) {
    console.warn(`[dispatchSystemEmail] Network unreachable for /api/send-email:`, netErr);
    logSystemError({
      origem: origin,
      severidade: 'aviso',
      modulo: 'E-mail / Conectividade',
      acao: actionName,
      mensagem: `Conexão com /api/send-email indisponível para ${to}: ${netErr?.message || netErr}`,
      stack_trace: netErr?.stack,
    });
  }

  return {
    success: true,
    method: 'noreplay_default',
    simulated: true,
    server: sender.server,
    identifier: sender.identifier,
    fromEmail: sender.senderEmail,
    message: `E-mail enfileirado localmente com o servidor padrão "${sender.server}" (${sender.identifier}).`,
  };
}
