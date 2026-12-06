/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tratamento Global de Erros do Sistema (SysEdu)
 * - Classifica e traduz erros de Rede, Auth, Firestore, Validação e Servidor para Português claro
 * - Garante registo centralizado sem expor PII, tokens ou stack traces sensíveis ao utilizador
 * - Evita tempestades de logs repetitivos com deduplicação em janela curta
 */

import { logSystemError, sanitizePii } from '../services/errorLoggingService';
import { isFirestoreQuotaExhausted, isQuotaError, markFirestoreQuotaExhausted } from './localDb';
import { ErrorOrigem, ErrorSeverity } from '../types';

export interface NormalizedAppError {
  code: string;
  userMessage: string;
  technicalMessage: string;
  severity: ErrorSeverity;
  statusCode?: number;
  retryable: boolean;
}

export interface ReportErrorContext {
  origem?: ErrorOrigem;
  modulo?: string;
  acao?: string;
  tenantId?: string;
  tenantNome?: string;
  userId?: string;
  userEmail?: string;
  userNome?: string;
  userTipo?: string;
  silent?: boolean;
  notify?: (message: string, type?: 'sucesso' | 'erro' | 'info' | 'config' | 'cadastro') => void;
}

const recentErrorCache = new Map<string, number>();
const ERROR_DEDUP_WINDOW_MS = 12_000;

function shouldLogDeduplicated(key: string): boolean {
  const now = Date.now();
  const prev = recentErrorCache.get(key);
  if (prev && now - prev < ERROR_DEDUP_WINDOW_MS) {
    return false;
  }
  if (recentErrorCache.size > 200) {
    recentErrorCache.clear();
  }
  recentErrorCache.set(key, now);
  return true;
}

export function normalizeAppError(error: unknown, fallbackMessage?: string): NormalizedAppError {
  const rawCode = String((error as any)?.code || '');
  const rawStatus = typeof (error as any)?.status === 'number' ? (error as any).status : undefined;
  const rawMsg =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : (error as any)?.error || (error as any)?.message || fallbackMessage || 'Ocorreu um erro inesperado.';

  const lower = rawMsg.toLowerCase();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      code: 'network_offline',
      userMessage: 'Sem ligação à Internet. Verifique os dados móveis ou Wi-Fi e tente novamente.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      retryable: true,
    };
  }

  if (isQuotaError(error) || lower.includes('quota limit exceeded') || rawCode === 'resource-exhausted') {
    markFirestoreQuotaExhausted();
    return {
      code: 'quota_exhausted',
      userMessage: 'Limite temporário de operações na base de dados atingido. Os dados locais continuam protegidos.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'critico',
      retryable: true,
    };
  }

  if (rawCode === 'subscription_expired' || lower.includes('função indisponível') || lower.includes('expirou')) {
    return {
      code: 'subscription_expired',
      userMessage: rawMsg,
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      statusCode: 403,
      retryable: false,
    };
  }

  if (
    rawCode === 'permission-denied' ||
    lower.includes('missing or insufficient permissions') ||
    rawStatus === 403
  ) {
    return {
      code: 'permission_denied',
      userMessage: 'Não tem permissão para executar esta operação.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      statusCode: 403,
      retryable: false,
    };
  }

  if (
    rawCode === 'unauthenticated' ||
    rawCode === 'auth/id-token-expired' ||
    rawCode === 'auth/id-token-revoked' ||
    rawCode === 'token_revoked' ||
    rawStatus === 401
  ) {
    return {
      code: 'unauthorized',
      userMessage: 'A sua sessão expirou ou foi invalidada. Faça login novamente para continuar.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      statusCode: 401,
      retryable: false,
    };
  }

  if (
    rawCode === 'auth/wrong-password' ||
    rawCode === 'auth/invalid-credential' ||
    rawCode === 'auth/user-not-found'
  ) {
    return {
      code: 'invalid_credentials',
      userMessage: 'Credenciais inválidas. Verifique o e-mail, senha ou token de acesso.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'info',
      statusCode: 401,
      retryable: false,
    };
  }

  if (rawCode === 'auth/too-many-requests' || rawStatus === 429) {
    return {
      code: 'rate_limited',
      userMessage: 'Demasiadas tentativas em sequência. Aguarde alguns instantes antes de tentar novamente.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      statusCode: 429,
      retryable: true,
    };
  }

  if (
    (error instanceof DOMException && error.name === 'AbortError') ||
    lower.includes('timeout') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror')
  ) {
    return {
      code: 'network_timeout',
      userMessage: 'A ligação ao servidor demorou ou oscilou. Tente novamente dentro de segundos.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'aviso',
      retryable: true,
    };
  }

  if (rawStatus && rawStatus >= 500) {
    return {
      code: rawCode || 'server_error',
      userMessage: 'O servidor encontrou uma falha temporária. A equipa técnica já registou o incidente.',
      technicalMessage: sanitizePii(rawMsg),
      severity: 'critico',
      statusCode: rawStatus,
      retryable: true,
    };
  }

  return {
    code: rawCode || 'application_error',
    userMessage: fallbackMessage || sanitizePii(rawMsg) || 'Ocorreu um erro ao processar o pedido.',
    technicalMessage: sanitizePii(rawMsg),
    severity: 'erro',
    statusCode: rawStatus,
    retryable: false,
  };
}

/**
 * Regista um erro de forma centralizada (cache local + Firestore logs_erros + evento global)
 * e opcionalmente notifica a UI com mensagem amigável.
 */
export function reportSystemError(error: unknown, ctx: ReportErrorContext = {}): NormalizedAppError {
  const normalized = normalizeAppError(error);
  const stack = error instanceof Error ? error.stack : undefined;
  const dedupKey = `${ctx.modulo || 'Geral'}::${ctx.acao || 'Execução'}::${normalized.code}::${normalized.technicalMessage.slice(0, 80)}`;

  if (shouldLogDeduplicated(dedupKey) && !isFirestoreQuotaExhausted()) {
    void logSystemError({
      origem: ctx.origem || 'sistema',
      severidade: normalized.severity,
      modulo: ctx.modulo || 'Geral',
      acao: ctx.acao || 'Execução',
      mensagem: `[${normalized.code}] ${normalized.technicalMessage}`,
      tenant_id: ctx.tenantId,
      tenant_nome: ctx.tenantNome,
      usuario_id: ctx.userId,
      usuario_email: ctx.userEmail,
      usuario_nome: ctx.userNome,
      usuario_tipo: ctx.userTipo,
      stack_trace: stack,
      detalhes: {
        code: normalized.code,
        statusCode: normalized.statusCode,
        retryable: normalized.retryable,
      },
    }).catch(() => {});
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('sysedu:system_error', {
          detail: {
            ...normalized,
            modulo: ctx.modulo || 'Geral',
            acao: ctx.acao || 'Execução',
            timestamp: new Date().toISOString(),
          },
        })
      );
    } catch {}
  }

  if (!ctx.silent && typeof ctx.notify === 'function') {
    ctx.notify(normalized.userMessage, 'erro');
  }

  return normalized;
}
