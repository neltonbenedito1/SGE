/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Gestão multi-tenant de recursos do Estúdio n8n:
 * - Webhooks configurados por tenant (com segredo HMAC-SHA256 exibido uma única vez)
 * - Plugins e extensões configurados por tenant (anti-SSRF no endpoint)
 * - Histórico e restauro de versões / rascunhos de workflows
 */

import crypto from 'crypto';
import { AuthenticatedUser, getFirestoreInstance } from '../middleware/auth';
import { recordAuditLog } from '../security/audit';
import { timingSafeCompare } from '../security/authManager';
import { encryptField } from '../security/fieldEncryption';
import { assertSafeWebhookUrl } from './supportAiService';
import type {
  N8nWorkflowDefinition,
  TenantPluginRecord,
  TenantWebhookCreatedResult,
  TenantWebhookRecord,
  WorkflowVersionRecord,
} from '../../src/types';

export const WORKFLOW_WEBHOOKS_COL = 'support_ai_webhooks';
export const WORKFLOW_WEBHOOK_SECRETS_COL = 'support_ai_webhook_secrets';
export const WORKFLOW_PLUGINS_COL = 'support_ai_plugins';
export const WORKFLOW_VERSIONS_COL = 'support_ai_workflow_versions';

function normalizeTenantScope(tenantId?: string): string {
  const clean = String(tenantId || '').trim();
  return clean || 'global';
}

function buildSecretHint(secret: string): string {
  if (secret.length <= 12) return '••••';
  return `${secret.slice(0, 8)}...${secret.slice(-4)}`;
}

// ============================================================================
// WEBHOOKS DO TENANT
// ============================================================================

export async function listTenantWebhooks(tenantId?: string): Promise<TenantWebhookRecord[]> {
  const db = getFirestoreInstance();
  const targetTenant = normalizeTenantScope(tenantId);
  const snap = await db.collection(WORKFLOW_WEBHOOKS_COL).where('tenant_id', '==', targetTenant).get();
  const items: TenantWebhookRecord[] = [];
  snap.docs.forEach((doc: any) => {
    const data = doc.data() || {};
    items.push({
      id: doc.id,
      tenant_id: String(data.tenant_id || targetTenant),
      nome: String(data.nome || 'Webhook'),
      descricao: data.descricao ? String(data.descricao) : '',
      direcao: data.direcao === 'saida' ? 'saida' : 'entrada',
      url: String(data.url || ''),
      secret_hint: String(data.secret_hint || '••••'),
      ativo: data.ativo !== false,
      eventos: Array.isArray(data.eventos) ? data.eventos.map(String) : ['ticket.created'],
      created_at: String(data.created_at || ''),
      updated_at: String(data.updated_at || ''),
      created_by: String(data.created_by || ''),
    });
  });
  return items.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

export async function createTenantWebhook(
  input: {
    tenant_id?: string;
    nome: string;
    descricao?: string;
    direcao: 'entrada' | 'saida';
    url?: string;
    eventos?: string[];
  },
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<TenantWebhookCreatedResult> {
  const db = getFirestoreInstance();
  const tenantId = normalizeTenantScope(input.tenant_id);
  const nowIso = new Date().toISOString();
  const webhookRef = db.collection(WORKFLOW_WEBHOOKS_COL).doc();
  const webhookId = webhookRef.id;

  let finalUrl = '';
  if (input.direcao === 'saida') {
    if (!String(input.url || '').trim()) {
      throw new Error('Webhooks de saída exigem um URL HTTPS de destino.');
    }
    finalUrl = assertSafeWebhookUrl(input.url);
  } else {
    finalUrl = `/api/webhooks/n8n/tenant/${encodeURIComponent(tenantId)}/${encodeURIComponent(webhookId)}`;
  }

  const rawSecret = `sge_whsec_${crypto.randomBytes(24).toString('hex')}`;
  const secretHash = crypto.createHash('sha256').update(rawSecret).digest('hex');
  const secretEnc = encryptField(rawSecret);
  const secretHint = buildSecretHint(rawSecret);

  const record: TenantWebhookRecord = {
    id: webhookId,
    tenant_id: tenantId,
    nome: input.nome.trim(),
    descricao: (input.descricao || '').trim(),
    direcao: input.direcao,
    url: finalUrl,
    secret_hint: secretHint,
    ativo: true,
    eventos: Array.isArray(input.eventos) && input.eventos.length > 0 ? input.eventos : ['ticket.created'],
    created_at: nowIso,
    updated_at: nowIso,
    created_by: actor.email || actor.uid,
  };

  const batch = db.batch();
  batch.set(webhookRef, record);
  batch.set(db.collection(WORKFLOW_WEBHOOK_SECRETS_COL).doc(webhookId), {
    webhook_id: webhookId,
    tenant_id: tenantId,
    secret_hash: secretHash,
    encrypted_secret: secretEnc,
    secret_hint: secretHint,
    created_at: nowIso,
  });
  await batch.commit();

  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'create',
    entity: 'support_ai_webhook',
    entity_id: webhookId,
    tenant_id: tenantId,
    after_state: { nome: record.nome, direcao: record.direcao, ativo: record.ativo },
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  return {
    item: record,
    secret_once: rawSecret,
  };
}

export async function updateTenantWebhook(
  webhookId: string,
  tenantScope: string | undefined,
  updates: {
    nome?: string;
    descricao?: string;
    url?: string;
    ativo?: boolean;
    eventos?: string[];
  },
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<TenantWebhookRecord | null> {
  const db = getFirestoreInstance();
  const ref = db.collection(WORKFLOW_WEBHOOKS_COL).doc(webhookId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const existing = snap.data() as TenantWebhookRecord;
  if (tenantScope && tenantScope !== 'global' && existing.tenant_id !== tenantScope) {
    return null;
  }

  const nextUrl =
    updates.url !== undefined && existing.direcao === 'saida'
      ? assertSafeWebhookUrl(updates.url)
      : existing.url;

  const patch: Partial<TenantWebhookRecord> = {
    ...(updates.nome !== undefined ? { nome: updates.nome.trim() } : {}),
    ...(updates.descricao !== undefined ? { descricao: updates.descricao.trim() } : {}),
    ...(updates.url !== undefined ? { url: nextUrl } : {}),
    ...(updates.ativo !== undefined ? { ativo: updates.ativo } : {}),
    ...(updates.eventos !== undefined ? { eventos: updates.eventos } : {}),
    updated_at: new Date().toISOString(),
  };

  await ref.set(patch, { merge: true });
  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'update',
    entity: 'support_ai_webhook',
    entity_id: webhookId,
    tenant_id: existing.tenant_id,
    after_state: patch,
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  const refreshed = await ref.get();
  return { ...(refreshed.data() as TenantWebhookRecord), id: webhookId };
}

export async function deleteTenantWebhook(
  webhookId: string,
  tenantScope: string | undefined,
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<boolean> {
  const db = getFirestoreInstance();
  const ref = db.collection(WORKFLOW_WEBHOOKS_COL).doc(webhookId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const existing = snap.data() as TenantWebhookRecord;
  if (tenantScope && tenantScope !== 'global' && existing.tenant_id !== tenantScope) {
    return false;
  }

  const batch = db.batch();
  batch.delete(ref);
  batch.delete(db.collection(WORKFLOW_WEBHOOK_SECRETS_COL).doc(webhookId));
  await batch.commit();

  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'delete',
    entity: 'support_ai_webhook',
    entity_id: webhookId,
    tenant_id: existing.tenant_id,
    before_state: { nome: existing.nome, direcao: existing.direcao },
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  return true;
}

export async function verifyTenantWebhookInboundRequest(params: {
  tenantId: string;
  webhookId: string;
  rawBody: Buffer | string;
  signatureHeader?: string;
  secretHeader?: string;
}): Promise<{ ok: boolean; status: number; webhook?: TenantWebhookRecord; error?: string }> {
  const db = getFirestoreInstance();
  const [hookSnap, secretSnap] = await Promise.all([
    db.collection(WORKFLOW_WEBHOOKS_COL).doc(params.webhookId).get(),
    db.collection(WORKFLOW_WEBHOOK_SECRETS_COL).doc(params.webhookId).get(),
  ]);
  if (!hookSnap.exists || !secretSnap.exists) {
    return { ok: false, status: 404, error: 'Webhook do tenant não encontrado.' };
  }

  const webhook = { ...(hookSnap.data() as TenantWebhookRecord), id: hookSnap.id };
  if (webhook.tenant_id !== params.tenantId) {
    return { ok: false, status: 403, error: 'Tenant do webhook inválido.' };
  }
  if (!webhook.ativo) {
    return { ok: false, status: 403, error: 'Webhook desactivado.' };
  }

  const secretData = secretSnap.data() || {};
  const expectedHash = String(secretData.secret_hash || '');
  const sigHeader = String(params.signatureHeader || '').trim();
  if (sigHeader) {
    // Expect SHA-256 HMAC using the tenant webhook secret (or decrypted secret)
    // Wait: we can decrypt encrypted_secret or check raw secret hash when sent via x-n8n-secret
    const { decryptField } = await import('../security/fieldEncryption');
    const plainSecret = decryptField(String(secretData.encrypted_secret || ''));
    const providedHex = sigHeader.startsWith('sha256=') ? sigHeader.slice(7).trim() : sigHeader;
    const expectedHmac = crypto.createHmac('sha256', plainSecret).update(params.rawBody).digest('hex');
    if (providedHex && timingSafeCompare(providedHex, expectedHmac)) {
      return { ok: true, status: 200, webhook };
    }
    return { ok: false, status: 401, error: 'Assinatura HMAC X-SGE-Signature inválida para este tenant.' };
  }

  const rawProvided = String(params.secretHeader || '').trim();
  if (rawProvided) {
    const providedHash = crypto.createHash('sha256').update(rawProvided).digest('hex');
    if (expectedHash && timingSafeCompare(providedHash, expectedHash)) {
      return { ok: true, status: 200, webhook };
    }
  }

  return { ok: false, status: 401, error: 'Cabeçalho de assinatura HMAC ou segredo do webhook ausente.' };
}

// ============================================================================
// PLUGINS / EXTENSÕES DO TENANT
// ============================================================================

export async function listTenantPlugins(tenantId?: string): Promise<TenantPluginRecord[]> {
  const db = getFirestoreInstance();
  const targetTenant = normalizeTenantScope(tenantId);
  const snap = await db.collection(WORKFLOW_PLUGINS_COL).where('tenant_id', '==', targetTenant).get();
  const items: TenantPluginRecord[] = [];
  snap.docs.forEach((doc: any) => {
    const d = doc.data() || {};
    items.push({
      id: doc.id,
      tenant_id: String(d.tenant_id || targetTenant),
      nome: String(d.nome || 'Plugin'),
      tipo: d.tipo || 'custom_api',
      descricao: d.descricao ? String(d.descricao) : '',
      endpoint_url: d.endpoint_url ? String(d.endpoint_url) : '',
      versao: String(d.versao || '1.0.0'),
      ativo: d.ativo !== false,
      config_publica: typeof d.config_publica === 'object' && d.config_publica ? d.config_publica : {},
      created_at: String(d.created_at || ''),
      updated_at: String(d.updated_at || ''),
      created_by: String(d.created_by || ''),
    });
  });
  return items.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

export async function createTenantPlugin(
  input: {
    tenant_id?: string;
    nome: string;
    tipo: TenantPluginRecord['tipo'];
    descricao?: string;
    endpoint_url?: string;
    versao?: string;
    config_publica?: Record<string, any>;
  },
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<TenantPluginRecord> {
  const db = getFirestoreInstance();
  const tenantId = normalizeTenantScope(input.tenant_id);
  const safeEndpoint = input.endpoint_url?.trim() ? assertSafeWebhookUrl(input.endpoint_url) : '';
  const nowIso = new Date().toISOString();
  const ref = db.collection(WORKFLOW_PLUGINS_COL).doc();

  const record: TenantPluginRecord = {
    id: ref.id,
    tenant_id: tenantId,
    nome: input.nome.trim(),
    tipo: input.tipo,
    descricao: (input.descricao || '').trim(),
    endpoint_url: safeEndpoint,
    versao: (input.versao || '1.0.0').trim(),
    ativo: true,
    config_publica: input.config_publica || {},
    created_at: nowIso,
    updated_at: nowIso,
    created_by: actor.email || actor.uid,
  };

  await ref.set(record);
  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'create',
    entity: 'support_ai_plugin',
    entity_id: ref.id,
    tenant_id: tenantId,
    after_state: { nome: record.nome, tipo: record.tipo, ativo: record.ativo },
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  return record;
}

export async function updateTenantPlugin(
  pluginId: string,
  tenantScope: string | undefined,
  updates: {
    nome?: string;
    descricao?: string;
    endpoint_url?: string;
    versao?: string;
    ativo?: boolean;
    config_publica?: Record<string, any>;
  },
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<TenantPluginRecord | null> {
  const db = getFirestoreInstance();
  const ref = db.collection(WORKFLOW_PLUGINS_COL).doc(pluginId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const existing = snap.data() as TenantPluginRecord;
  if (tenantScope && tenantScope !== 'global' && existing.tenant_id !== tenantScope) {
    return null;
  }

  const safeEndpoint =
    updates.endpoint_url !== undefined
      ? updates.endpoint_url.trim()
        ? assertSafeWebhookUrl(updates.endpoint_url)
        : ''
      : existing.endpoint_url;

  const patch: Partial<TenantPluginRecord> = {
    ...(updates.nome !== undefined ? { nome: updates.nome.trim() } : {}),
    ...(updates.descricao !== undefined ? { descricao: updates.descricao.trim() } : {}),
    ...(updates.endpoint_url !== undefined ? { endpoint_url: safeEndpoint } : {}),
    ...(updates.versao !== undefined ? { versao: updates.versao.trim() } : {}),
    ...(updates.ativo !== undefined ? { ativo: updates.ativo } : {}),
    ...(updates.config_publica !== undefined ? { config_publica: updates.config_publica } : {}),
    updated_at: new Date().toISOString(),
  };

  await ref.set(patch, { merge: true });
  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'update',
    entity: 'support_ai_plugin',
    entity_id: pluginId,
    tenant_id: existing.tenant_id,
    after_state: patch,
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  const refreshed = await ref.get();
  return { ...(refreshed.data() as TenantPluginRecord), id: pluginId };
}

export async function deleteTenantPlugin(
  pluginId: string,
  tenantScope: string | undefined,
  actor: AuthenticatedUser,
  meta?: { ip?: string; userAgent?: string }
): Promise<boolean> {
  const db = getFirestoreInstance();
  const ref = db.collection(WORKFLOW_PLUGINS_COL).doc(pluginId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const existing = snap.data() as TenantPluginRecord;
  if (tenantScope && tenantScope !== 'global' && existing.tenant_id !== tenantScope) {
    return false;
  }

  await ref.delete();
  await recordAuditLog({
    actor_id: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    action: 'delete',
    entity: 'support_ai_plugin',
    entity_id: pluginId,
    tenant_id: existing.tenant_id,
    before_state: { nome: existing.nome, tipo: existing.tipo },
    ip: meta?.ip,
    user_agent: meta?.userAgent,
  });

  return true;
}

// ============================================================================
// VERSIONAMENTO E RASCUNHOS DE WORKFLOWS
// ============================================================================

export async function listWorkflowVersions(
  agentId: string,
  tenantScope?: string
): Promise<WorkflowVersionRecord[]> {
  const db = getFirestoreInstance();
  const snap = await db.collection(WORKFLOW_VERSIONS_COL).where('agent_id', '==', agentId).get();
  const items: WorkflowVersionRecord[] = [];
  snap.docs.forEach((doc: any) => {
    const d = doc.data() || {};
    const tId = String(d.tenant_id || 'global');
    if (tenantScope && tenantScope !== 'global' && tId !== tenantScope) return;
    items.push({
      id: doc.id,
      agent_id: String(d.agent_id || agentId),
      tenant_id: tId,
      version_number: Number(d.version_number || 1),
      label: String(d.label || `Versão ${d.version_number || 1}`),
      is_draft: Boolean(d.is_draft),
      workflow: d.workflow,
      n8n_webhook_url: d.n8n_webhook_url ? String(d.n8n_webhook_url) : undefined,
      created_at: String(d.created_at || ''),
      created_by: String(d.created_by || ''),
    });
  });
  return items
    .sort((a, b) => {
      const vDiff = (b.version_number || 0) - (a.version_number || 0);
      if (vDiff !== 0) return vDiff;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    })
    .slice(0, 30);
}

export async function createWorkflowVersionSnapshot(params: {
  agentId: string;
  tenantId: string;
  workflow: N8nWorkflowDefinition;
  n8nWebhookUrl?: string;
  label?: string;
  isDraft: boolean;
  actor: AuthenticatedUser;
}): Promise<WorkflowVersionRecord> {
  const db = getFirestoreInstance();
  const existing = await listWorkflowVersions(params.agentId);
  const nextNumber =
    existing.length > 0 ? Math.max(...existing.map((v) => v.version_number || 0)) + 1 : 1;
  const ref = db.collection(WORKFLOW_VERSIONS_COL).doc();
  const nowIso = new Date().toISOString();

  const record: WorkflowVersionRecord = {
    id: ref.id,
    agent_id: params.agentId,
    tenant_id: normalizeTenantScope(params.tenantId),
    version_number: nextNumber,
    label: (params.label || (params.isDraft ? `Rascunho v${nextNumber}` : `Versão publicada v${nextNumber}`)).trim(),
    is_draft: params.isDraft,
    workflow: params.workflow,
    n8n_webhook_url: params.n8nWebhookUrl || '',
    created_at: nowIso,
    created_by: params.actor.email || params.actor.uid,
  };

  await ref.set(record);
  return record;
}

export async function getWorkflowVersionById(
  agentId: string,
  versionId: string,
  tenantScope?: string
): Promise<WorkflowVersionRecord | null> {
  const db = getFirestoreInstance();
  const snap = await db.collection(WORKFLOW_VERSIONS_COL).doc(versionId).get();
  if (!snap.exists) return null;
  const data = snap.data() as WorkflowVersionRecord;
  if (data.agent_id !== agentId) return null;
  if (tenantScope && tenantScope !== 'global' && data.tenant_id !== tenantScope) return null;
  return { ...data, id: snap.id };
}
