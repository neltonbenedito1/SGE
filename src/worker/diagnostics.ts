/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Diagnóstico de configuração do Worker (GET /api/health/diagnostics).
 * Devolve apenas estados e tempos, nunca valores de segredos.
 */

import { firestore } from '../../server/db/store';
import { bindDb, ensureSchema } from './data';
import { getBootstrapStatus, getStartupError, type WebEnv } from './webAuth';
import { ensureSessionSecret } from './sessionSecret';
import { hashPasswordPBKDF2, randomHex } from './webCrypto';

type Step = { ok: boolean; ms?: number; detail?: string };

async function step(fn: () => Promise<string | void>): Promise<Step> {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { ok: true, ms: Date.now() - t0, ...(detail ? { detail } : {}) };
  } catch (e: any) {
    return { ok: false, ms: Date.now() - t0, detail: String(e?.message || e).slice(0, 300) };
  }
}

export async function runDiagnostics(env: WebEnv & { DB?: unknown; FILES?: unknown; CF_VERSION_METADATA?: { id?: string; tag?: string; timestamp?: string } }, host?: string) {
  const report: Record<string, unknown> = {
    host: host || null,
    worker: env.CF_VERSION_METADATA ? { versionId: env.CF_VERSION_METADATA.id, deployedAt: env.CF_VERSION_METADATA.timestamp } : 'sem metadados de versão',
    bindings: { DB: Boolean(env.DB), FILES: Boolean(env.FILES) },
    // Apenas nomes (nunca valores) das variáveis visíveis para este Worker em execução.
    envNames: Object.keys(env as Record<string, unknown>).sort(),
    secrets: {
      SESSION_SIGNING_SECRET: String(env.SESSION_SIGNING_SECRET || '').length >= 32 ? 'ok' : 'em falta ou com menos de 32 caracteres',
      SUPERADMIN_EMAIL: Boolean(String(env.SUPERADMIN_EMAIL || '').trim()),
      SUPERADMIN_PASSWORD: Boolean(String(env.SUPERADMIN_PASSWORD || '').trim()),
    },
  };
  if (!bindDb(env.DB as any)) return { ...report, db: { ok: false, detail: 'Binding D1 "DB" não configurado.' } };

  report.schema = await step(async () => {
    await ensureSchema(env.DB as any);
    return 'esquema presente';
  });
  report.sessionSecret = await step(async () => {
    const src = await ensureSessionSecret(env as any);
    return src === 'worker'
      ? 'segredo do Worker (SESSION_SIGNING_SECRET)'
      : 'segredo gerado e guardado no D1 (defina SESSION_SIGNING_SECRET no Worker para o substituir)';
  });
  report.db = await step(async () => {
    const snap = await firestore.collection('planos').limit(1).get();
    return `leitura ok (planos: ${snap.size >= 0 ? 'acessível' : '?'})`;
  });
  report.bootstrap = await step(async () => {
    const s = await getBootstrapStatus();
    return `initialized=${s.initialized}`;
  });
  report.startupError = getStartupError();
  report.pbkdf2 = await step(async () => {
    const h = await hashPasswordPBKDF2('diagnostico', randomHex(8));
    return `hash de ${h.length} caracteres`;
  });
  report.writeTest = await step(async () => {
    const ref = firestore.collection('_diagnostics').doc('ping');
    await ref.set({ at: new Date().toISOString() });
    await ref.delete();
  });
  return report;
}
