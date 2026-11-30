/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Serviço do Módulo "Ambiente de Teste" no Painel de Funcionário.
 * Provisiona, altera o perfil institucional e reinicia um tenant universal
 * isolado por funcionário (sandbox_staff_<id>) com acesso total de testes.
 */

import { getFirestoreInstance } from '../middleware/auth';
import type { SupportAuthContext } from '../middleware/supportAuth';
import { recordAuditLog } from '../security/audit';
import type { Tenant, TenantConfig, TipoInstituicao } from '../../src/types';

const TENANTS_COL = 'tenants';
const BATCH_LIMIT = 400;

export const SANDBOX_TENANT_COLLECTIONS = [
  'escolas',
  'provincias',
  'salas',
  'docentes',
  'estudantes',
  'turmas',
  'classes',
  'classes_escolares',
  'cursos',
  'cadeiras',
  'inscricoes_cadeiras',
  'pautas',
  'pauta_geral',
  'processos_aluno',
  'processos_docentes',
  'calendario',
  'ferias',
  'feriados',
  'atividades',
  'avaliacoes',
  'exames_agendamentos',
  'plano_aulas',
  'livros',
  'edicoes',
  'faturas_estudantes',
  'assiduidade_logs',
  'notificacoes',
  'custom_forms',
  'global_permissions',
  'configuracoes',
  'smtp_configs',
  'pending_emails',
  'importacoes_pendentes',
  'support_tickets',
  'support_messages',
  'support_assignments',
  'support_events',
  'support_attachments',
  'log_admins',
];

const VALID_INSTITUTION_TYPES: TipoInstituicao[] = ['global', 'escola', 'instituto', 'universidade'];

export function buildSandboxTenantId(ownerKey: string): string {
  const sanitized = String(ownerKey || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  if (!sanitized) {
    throw new Error('Identificador de funcionário inválido para ambiente de teste.');
  }
  return `sandbox_staff_${sanitized}`;
}

export function resolveSandboxOwnerKey(ctx: SupportAuthContext): string {
  return ctx.agent?.id || ctx.caller.uid;
}

export function getExpectedSandboxTenantId(ctx: SupportAuthContext): string {
  return buildSandboxTenantId(resolveSandboxOwnerKey(ctx));
}

export function isSandboxTenantOwnedByContext(
  candidateTenantId: string | undefined | null,
  ctx: SupportAuthContext
): boolean {
  if (!candidateTenantId || typeof candidateTenantId !== 'string') return false;
  const clean = candidateTenantId.trim();
  if (!clean.startsWith('sandbox_staff_')) return false;
  if (ctx.isSuperAdmin) return true;
  if (clean === getExpectedSandboxTenantId(ctx)) return true;
  if (ctx.caller.uid && clean === buildSandboxTenantId(ctx.caller.uid)) return true;
  return false;
}

export function buildSandboxUniversalConfig(
  sandboxTenantId: string,
  institutionName: string
): TenantConfig {
  const nowYear = new Date().getFullYear();
  return {
    id: `config_${sandboxTenantId}`,
    tenant_id: sandboxTenantId,
    nome_instituicao: institutionName,
    logo_url: '',
    endereco: 'Ambiente de Teste Isolado',
    contacto: '+258 84 000 0000',
    ano_letivo_atual: `${nowYear}`,
    escala_avaliacao: '0-20',
    notificacoes_email: true,
    moeda_padrao: 'MZN',
    pautas_num_avaliacoes: 2,
    pautas_tipo_periodo: 'Trimestral',
    pautas_metodo_calculo: 'Aritmética',
    pautas_peso_provas: 60,
    pautas_peso_trabalhos: 40,
    pautas_nota_aprovacao: 10,
    pautas_nota_admissao: 10,
  };
}

export async function ensureEmployeeSandbox(
  ctx: SupportAuthContext,
  preferredInstitutionType?: TipoInstituicao
): Promise<{
  tenant: Tenant;
  config: TenantConfig;
  created: boolean;
}> {
  const db = getFirestoreInstance();
  const sandboxTenantId = getExpectedSandboxTenantId(ctx);
  const ownerName = ctx.agent?.nome || ctx.caller.nome || ctx.caller.email || 'Funcionário';
  const institutionName = `Ambiente de Teste — ${ownerName}`;
  const nowIso = new Date().toISOString();

  const tenantRef = db.collection(TENANTS_COL).doc(sandboxTenantId);
  const existingSnap = await tenantRef.get();

  let created = false;
  let tenantData: Tenant;

  if (!existingSnap.exists) {
    created = true;
    const chosenType: TipoInstituicao =
      preferredInstitutionType && VALID_INSTITUTION_TYPES.includes(preferredInstitutionType)
        ? preferredInstitutionType
        : 'global';

    tenantData = {
      id: sandboxTenantId,
      nome: institutionName,
      slug: sandboxTenantId,
      plano_id: 'plano-plus',
      status: 'ativo',
      data_vencimento: '2099-12-31',
      data_renovacao: '2099-12-31',
      created_at: nowIso,
      email_admin: ctx.caller.email || 'suporte@sysedu.mz',
      telefone: '+258 84 000 0000',
      endereco: 'Ambiente de Teste Isolado',
      deleted_at: null,
      tipoInstituicao: chosenType,
      ai_translation_enabled: true,
      assiduidadeAtiva: true,
      pais_origem: 'Moçambique',
      is_sandbox: true,
      sandbox_owner_uid: ctx.caller.uid,
      sandbox_owner_agent_id: ctx.agent?.id || '',
      sandbox_owner_email: ctx.caller.email || '',
    };

    await tenantRef.set(tenantData);

    await recordAuditLog({
      actor_id: ctx.caller.uid,
      actor_email: ctx.caller.email || 'unknown',
      actor_role: ctx.caller.role || 'suporte',
      action: 'create',
      entity: 'support_sandbox',
      entity_id: sandboxTenantId,
      tenant_id: sandboxTenantId,
      metadata: {
        tipoInstituicao: chosenType,
        owner_agent_id: ctx.agent?.id || '',
      },
    });
  } else {
    const raw = (existingSnap.data() || {}) as Tenant;
    if (
      !ctx.isSuperAdmin &&
      raw.sandbox_owner_uid &&
      raw.sandbox_owner_uid !== ctx.caller.uid &&
      raw.sandbox_owner_agent_id !== ctx.agent?.id
    ) {
      throw new Error('SANDBOX_FORBIDDEN');
    }

    const patch: Partial<Tenant> = {
      id: sandboxTenantId,
      status: 'ativo',
      plano_id: 'plano-plus',
      deleted_at: null,
      is_sandbox: true,
      assiduidadeAtiva: true,
    };
    if (!raw.tipoInstituicao) {
      patch.tipoInstituicao = 'global';
    }
    if (preferredInstitutionType && VALID_INSTITUTION_TYPES.includes(preferredInstitutionType)) {
      patch.tipoInstituicao = preferredInstitutionType;
    }

    await tenantRef.set(patch, { merge: true });
    tenantData = { ...raw, ...patch, id: sandboxTenantId } as Tenant;
  }

  // Garantir que existe configuração inicial para o módulo Configurações nunca abrir vazio
  const configId = `config_${sandboxTenantId}`;
  const configRef = db.collection('configuracoes').doc(configId);
  const configSnap = await configRef.get();
  let configData: TenantConfig;

  if (!configSnap.exists) {
    configData = buildSandboxUniversalConfig(sandboxTenantId, institutionName);
    await configRef.set(configData);
  } else {
    configData = { ...(configSnap.data() as TenantConfig), id: configSnap.id };
  }

  return { tenant: tenantData, config: configData, created };
}

export async function updateEmployeeSandboxInstitutionType(
  ctx: SupportAuthContext,
  tipoInstituicao: TipoInstituicao
): Promise<{ tenant: Tenant }> {
  if (!VALID_INSTITUTION_TYPES.includes(tipoInstituicao)) {
    throw new Error('Tipo de instituição inválido para o ambiente de teste.');
  }
  const { tenant } = await ensureEmployeeSandbox(ctx, tipoInstituicao);
  await recordAuditLog({
    actor_id: ctx.caller.uid,
    actor_email: ctx.caller.email || 'unknown',
    actor_role: ctx.caller.role || 'suporte',
    action: 'update',
    entity: 'support_sandbox',
    entity_id: tenant.id,
    tenant_id: tenant.id,
    metadata: { tipoInstituicao },
  });
  return { tenant };
}

async function deleteCollectionByField(
  db: any,
  colName: string,
  field: string,
  sandboxTenantId: string
): Promise<number> {
  let deleted = 0;
  try {
    while (true) {
      const snap = await db
        .collection(colName)
        .where(field, '==', sandboxTenantId)
        .limit(BATCH_LIMIT)
        .get();

      if (snap.empty || !snap.docs?.length) break;

      const batch = db.batch();
      let batchCount = 0;
      for (const d of snap.docs) {
        const data = d.data?.() || {};
        // Nunca eliminar contas globais de suporte ou super_admin
        if (colName === 'users' && (data.tipo === 'suporte' || data.tipo === 'super_admin' || data.role === 'super_admin')) {
          continue;
        }
        batch.delete(d.ref);
        batchCount++;
      }
      if (batchCount > 0) {
        await batch.commit();
        deleted += batchCount;
      }
      if (snap.docs.length < BATCH_LIMIT || batchCount === 0) break;
    }
  } catch (err) {
    console.warn(`[SupportSandbox] Aviso ao limpar ${colName}:`, err);
  }
  return deleted;
}

export async function resetEmployeeSandbox(
  ctx: SupportAuthContext,
  preferredInstitutionType: TipoInstituicao = 'global'
): Promise<{
  tenant: Tenant;
  config: TenantConfig;
  deletedRecords: number;
}> {
  const db = getFirestoreInstance();
  const sandboxTenantId = getExpectedSandboxTenantId(ctx);

  // Confirmar que o tenant alvo é estritamente um sandbox pertencente ao colaborador
  const tenantRef = db.collection(TENANTS_COL).doc(sandboxTenantId);
  const existingSnap = await tenantRef.get();
  if (existingSnap.exists) {
    const raw = existingSnap.data() || {};
    if (raw.is_sandbox !== true && !sandboxTenantId.startsWith('sandbox_staff_')) {
      throw new Error('SANDBOX_RESET_FORBIDDEN_ON_PRODUCTION_TENANT');
    }
    if (
      !ctx.isSuperAdmin &&
      raw.sandbox_owner_uid &&
      raw.sandbox_owner_uid !== ctx.caller.uid &&
      raw.sandbox_owner_agent_id !== ctx.agent?.id
    ) {
      throw new Error('SANDBOX_FORBIDDEN');
    }
  }

  let deletedRecords = 0;
  for (const col of SANDBOX_TENANT_COLLECTIONS) {
    deletedRecords += await deleteCollectionByField(db, col, 'tenant_id', sandboxTenantId);
  }
  deletedRecords += await deleteCollectionByField(db, 'planoAulas', 'tenantId', sandboxTenantId);
  deletedRecords += await deleteCollectionByField(db, 'users', 'tenant_id', sandboxTenantId);
  deletedRecords += await deleteCollectionByField(db, 'users', 'tenantId', sandboxTenantId);

  try {
    await db.collection('tenant_analytics').doc(sandboxTenantId).delete();
  } catch {}

  try {
    await tenantRef.delete();
  } catch {}

  const fresh = await ensureEmployeeSandbox(ctx, preferredInstitutionType);

  await recordAuditLog({
    actor_id: ctx.caller.uid,
    actor_email: ctx.caller.email || 'unknown',
    actor_role: ctx.caller.role || 'suporte',
    action: 'delete',
    entity: 'support_sandbox',
    entity_id: sandboxTenantId,
    tenant_id: sandboxTenantId,
    metadata: { operation: 'reset', deletedRecords, tipoInstituicao: preferredInstitutionType },
  });

  return {
    tenant: fresh.tenant,
    config: fresh.config,
    deletedRecords,
  };
}
