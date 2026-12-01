/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-side context collector for AI Support Agents.
 * Enforces the agent's `capacidades_acesso` checklist with strict tenant isolation,
 * requester-only gating ("apenas quando receber uma solicitação deste"),
 * secret/PII scrubbing, and confined read-only codebase feature extraction.
 */

import fs from 'fs';
import path from 'path';
import { getFirestoreInstance } from '../middleware/auth';
import { SYSTEM_MODULES, DEFAULT_CATEGORIES } from '../../src/config/permissionsDefaults';
import { INSTITUTION_TYPE_CONFIG } from '../../src/config/institutionTypes';
import {
  AI_CAPABILITIES_CATALOG,
  normalizeAiCapabilities,
  type AiCapabilityKey,
  type SupportAiCapabilities,
} from '../../src/shared/aiCapabilities';
import {
  getSubscriptionExpiryDateString,
  getTenantDaysRemaining,
  isTenantSubscriptionExpired,
} from '../../src/lib/subscriptionUtils';
import { normalizePaymentStatus } from '../../src/lib/superAdminMetrics';
import type { SupportAiAgentConfig } from '../../src/types';

export interface AiAuthorizedContextBlock {
  key: AiCapabilityKey;
  title: string;
  content: string;
}

export interface AiContextCollectionResult {
  capabilities: SupportAiCapabilities;
  contextBlocks: AiAuthorizedContextBlock[];
  usedCapabilities: AiCapabilityKey[];
  skippedCapabilities: Array<{ key: AiCapabilityKey; reason: string }>;
}

const ALLOWED_CODE_ROOT = path.resolve(process.cwd(), 'src');

// Curated safe architecture & feature files (never secrets, env, or credential loaders)
const SAFE_CODE_FILES_BY_TOPIC: Array<{
  relPath: string;
  topic: string;
  keywords: string[];
}> = [
  {
    relPath: 'config/permissionsDefaults.ts',
    topic: 'Módulos e Permissões por Perfil',
    keywords: ['permiss', 'modulo', 'perfil', 'acesso', 'docente', 'estudante', 'pai', 'director', 'pauta', 'turma'],
  },
  {
    relPath: 'config/institutionTypes.ts',
    topic: 'Tipos de Instituição (Escola, Instituto, Universidade, Global)',
    keywords: ['escola', 'instituto', 'universidade', 'global', 'trimestre', 'semestre', 'cadeira', 'classe', 'curso'],
  },
  {
    relPath: 'lib/subscriptionUtils.ts',
    topic: 'Regras de Subscrição, Vencimento e Renovação de Conta',
    keywords: ['expir', 'venc', 'renov', 'subscri', 'bloque', 'leitura', 'indispon', 'plano'],
  },
  {
    relPath: 'lib/currency.ts',
    topic: 'Moeda Global do Sistema e Formatação Financeira',
    keywords: ['moeda', 'mzn', 'usd', 'eur', 'zar', 'brl', 'aoa', 'gbp', 'pagamento', 'fatura', 'propina'],
  },
  {
    relPath: 'lib/portalNavigation.ts',
    topic: 'Navegação e Abas dos Portais (Tenant, Suporte, Superadmin)',
    keywords: ['aba', 'menu', 'portal', 'navega', 'dashboard', 'suporte', 'faq', 'sandbox'],
  },
  {
    relPath: 'shared/passwordPolicy.ts',
    topic: 'Política de Palavra-Passe e Segurança de Conta',
    keywords: ['senha', 'palavra-passe', 'password', 'login', 'entrar', 'recuperar', 'redefinir'],
  },
];

function sanitizeTextForPrompt(raw: unknown, maxLen = 400): string {
  const str = String(raw ?? '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[CHAVE_PROTEGIDA]')
    .replace(/(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{16,}/g, '[CHAVE_PROTEGIDA]')
    .replace(/whsec_[0-9A-Za-z]{16,}/g, '[CHAVE_PROTEGIDA]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[CHAVE_PROTEGIDA]')
    .replace(/eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g, '[TOKEN_PROTEGIDO]')
    .replace(/Bearer\s+[0-9A-Za-z._-]{16,}/gi, 'Bearer [PROTEGIDO]')
    .replace(/\s+/g, ' ')
    .trim();
  return str.length > maxLen ? `${str.slice(0, maxLen)}...` : str;
}

function readConfinedSafeFileExcerpt(relPath: string, maxChars = 1200): string | null {
  try {
    const resolved = path.resolve(ALLOWED_CODE_ROOT, relPath);
    if (!resolved.startsWith(ALLOWED_CODE_ROOT + path.sep)) {
      return null;
    }
    if (!fs.existsSync(resolved)) return null;
    const raw = fs.readFileSync(resolved, 'utf8');
    // Strip license header and collapse excessive blank lines
    const cleaned = raw
      .replace(/^\/\*\*[\s\S]*?\*\/\s*/m, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return sanitizeTextForPrompt(cleaned, maxChars);
  } catch {
    return null;
  }
}

function buildSystemCodeKnowledgeBlock(queryText: string): string {
  const qNorm = queryText.toLowerCase();
  const lines: string[] = [];

  lines.push('MÓDULOS OFICIAIS DO SGE (src/config/permissionsDefaults.ts):');
  const matchingModules = SYSTEM_MODULES.filter(
    (m) =>
      qNorm.includes(m.key.replace(/_/g, ' ')) ||
      qNorm.includes(m.label.toLowerCase()) ||
      m.description.toLowerCase().split(/\s+/).some((w) => w.length >= 4 && qNorm.includes(w))
  );
  const modsToShow = matchingModules.length > 0 ? matchingModules.slice(0, 8) : SYSTEM_MODULES.slice(0, 12);
  for (const m of modsToShow) {
    lines.push(`- ${m.label} (${m.key} · ${m.category}): ${m.description}`);
  }

  lines.push('\nTIPOS DE INSTITUIÇÃO SUPORTADOS (src/config/institutionTypes.ts):');
  for (const def of Object.values(INSTITUTION_TYPE_CONFIG)) {
    lines.push(`- ${def.label}: período padrão ${def.defaultPeriodType}, termo estudante="${def.terminology.student}", disciplina="${def.terminology.discipline}".`);
  }

  lines.push('\nPERFIS DE UTILIZADOR PADRÃO:');
  for (const cat of DEFAULT_CATEGORIES.slice(0, 5)) {
    lines.push(`- ${cat.nome} (${cat.codigo}): ${cat.descricao}`);
  }

  // Include focused code excerpts matching the requester's topic
  const matchedFiles = SAFE_CODE_FILES_BY_TOPIC.filter((entry) =>
    entry.keywords.some((kw) => qNorm.includes(kw))
  ).slice(0, 2);

  for (const entry of matchedFiles) {
    const excerpt = readConfinedSafeFileExcerpt(entry.relPath, 900);
    if (excerpt) {
      lines.push(`\nREFERÊNCIA TÉCNICA DO CÓDIGO (${entry.topic} · src/${entry.relPath}):\n${excerpt}`);
    }
  }

  return lines.join('\n').slice(0, 4200);
}

async function buildSystemLogsBlock(tenantId: string): Promise<string> {
  const db = getFirestoreInstance();
  const lines: string[] = [];

  try {
    const errSnap =
      tenantId && tenantId !== 'global'
        ? await db.collection('logs_erros').where('tenant_id', '==', tenantId).limit(20).get()
        : await db.collection('logs_erros').limit(20).get();

    const errs = errSnap.docs
      .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
      .sort((a: any, b: any) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 6);

    if (errs.length > 0) {
      lines.push('REGISTOS RECENTES DE ERROS (logs_erros):');
      for (const e of errs) {
        lines.push(
          `- [${e.created_at || 's/data'}] Módulo: ${sanitizeTextForPrompt(e.modulo || e.origem || 'geral', 60)} | Severidade: ${sanitizeTextForPrompt(e.severidade || 'erro', 24)} | Mensagem: ${sanitizeTextForPrompt(e.mensagem || e.erro || 'Sem detalhe', 180)}`
        );
      }
    }
  } catch {
    // ignore log read failure gracefully
  }

  try {
    const auditSnap =
      tenantId && tenantId !== 'global'
        ? await db.collection('audit_logs').where('tenant_id', '==', tenantId).limit(20).get()
        : await db.collection('audit_logs').limit(20).get();

    const audits = auditSnap.docs
      .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
      .sort((a: any, b: any) => String(b.timestamp || b.created_at || '').localeCompare(String(a.timestamp || a.created_at || '')))
      .slice(0, 6);

    if (audits.length > 0) {
      lines.push('\nEVENTOS RECENTES DE AUDITORIA (audit_logs):');
      for (const a of audits) {
        lines.push(
          `- [${a.timestamp || a.created_at || 's/data'}] Acção: ${sanitizeTextForPrompt(a.action || a.acao || 'evento', 50)} | Entidade: ${sanitizeTextForPrompt(a.entity || a.entidade || '-', 50)} | Papel: ${sanitizeTextForPrompt(a.actor_role || '-', 30)}`
        );
      }
    }
  } catch {
    // ignore audit read failure gracefully
  }

  if (lines.length === 0) {
    return `Sem registos recentes de erros críticos ou eventos de auditoria para o escopo "${tenantId || 'global'}".`;
  }
  return lines.join('\n');
}

async function resolveRequesterUserDoc(params: {
  requesterId?: string;
  requesterEmail?: string;
  tenantId: string;
}): Promise<Record<string, any> | null> {
  const db = getFirestoreInstance();
  try {
    if (params.requesterId) {
      const snap = await db.collection('users').doc(params.requesterId).get();
      if (snap.exists) {
        const data = snap.data() || {};
        const userTenant = String(data.tenant_id || '');
        if (
          params.tenantId === 'global' ||
          !userTenant ||
          userTenant === params.tenantId ||
          String(data.tipo || data.role || '') === 'super_admin'
        ) {
          return { id: snap.id, ...data };
        }
      }
    }

    if (params.requesterEmail) {
      const cleanEmail = params.requesterEmail.trim().toLowerCase();
      const qSnap =
        params.tenantId && params.tenantId !== 'global'
          ? await db.collection('users').where('email', '==', cleanEmail).where('tenant_id', '==', params.tenantId).limit(1).get()
          : await db.collection('users').where('email', '==', cleanEmail).limit(1).get();
      if (!qSnap.empty) {
        const d = qSnap.docs[0];
        return { id: d.id, ...(d.data() || {}) };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveTenantDoc(tenantId: string): Promise<Record<string, any> | null> {
  if (!tenantId || tenantId === 'global') return null;
  try {
    const db = getFirestoreInstance();
    const snap = await db.collection('tenants').doc(tenantId).get();
    if (!snap.exists) return null;
    return { id: snap.id, ...(snap.data() || {}) };
  } catch {
    return null;
  }
}

export async function collectAiAuthorizedContext(params: {
  config: SupportAiAgentConfig;
  queryText: string;
  subject: string;
  tenantId: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName?: string;
  requesterRole?: string;
  currentTicketId?: string;
  isLiveTicketRequest: boolean;
}): Promise<AiContextCollectionResult> {
  const capabilities = normalizeAiCapabilities(params.config.capacidades_acesso);
  const contextBlocks: AiAuthorizedContextBlock[] = [];
  const usedCapabilities: AiCapabilityKey[] = [];
  const skippedCapabilities: Array<{ key: AiCapabilityKey; reason: string }> = [];

  const hasRequesterIdentity = Boolean(
    (params.requesterId && params.requesterId.trim()) ||
      (params.requesterEmail && params.requesterEmail.trim())
  );
  const canAccessRequesterScoped = params.isLiveTicketRequest && hasRequesterIdentity;

  const isEnabled = (key: AiCapabilityKey) => Boolean(capabilities[key]);

  // Preload requester & tenant records only if needed and permitted
  const needsUserDoc =
    canAccessRequesterScoped &&
    (isEnabled('acessar_dados_solicitante') ||
      isEnabled('verificar_conta_usuario') ||
      isEnabled('consultar_permissoes_modulos') ||
      isEnabled('consultar_historico_solicitacoes'));

  const needsTenantDoc =
    params.tenantId !== 'global' &&
    ((canAccessRequesterScoped && isEnabled('verificar_conta_usuario')) ||
      isEnabled('consultar_faturacao_instituicao') ||
      isEnabled('consultar_estrutura_academica'));

  const [userDoc, tenantDoc] = await Promise.all([
    needsUserDoc
      ? resolveRequesterUserDoc({
          requesterId: params.requesterId,
          requesterEmail: params.requesterEmail,
          tenantId: params.tenantId,
        })
      : Promise.resolve(null),
    needsTenantDoc ? resolveTenantDoc(params.tenantId) : Promise.resolve(null),
  ]);

  // 1. Código e estrutura do sistema
  if (isEnabled('usar_codigo_sistema')) {
    const blockText = buildSystemCodeKnowledgeBlock(`${params.subject} ${params.queryText}`);
    contextBlocks.push({
      key: 'usar_codigo_sistema',
      title: 'BASE DE CÓDIGO E FUNCIONALIDADES DO SGE (SOMENTE LEITURA)',
      content: blockText,
    });
    usedCapabilities.push('usar_codigo_sistema');
  }

  // 2. Logs e erros do sistema
  if (isEnabled('acessar_logs_sistema')) {
    const logsText = await buildSystemLogsBlock(params.tenantId);
    contextBlocks.push({
      key: 'acessar_logs_sistema',
      title: 'LOGS DO SISTEMA E AUDITORIA RECENTE',
      content: logsText,
    });
    usedCapabilities.push('acessar_logs_sistema');
  }

  // 3. Dados do utilizador solicitante (apenas quando receber uma solicitação deste)
  if (isEnabled('acessar_dados_solicitante')) {
    if (!canAccessRequesterScoped) {
      skippedCapabilities.push({
        key: 'acessar_dados_solicitante',
        reason: 'Disponível apenas quando receber uma solicitação activa do utilizador solicitante.',
      });
    } else {
      let schoolName = '';
      const escolaId = userDoc?.escola_id ? String(userDoc.escola_id) : '';
      if (escolaId) {
        try {
          const escSnap = await getFirestoreInstance().collection('escolas').doc(escolaId).get();
          if (escSnap.exists) schoolName = String(escSnap.data()?.nome || '');
        } catch {}
      }

      const lines = [
        `Nome do solicitante: ${sanitizeTextForPrompt(userDoc?.nome || params.requesterName || 'Não identificado', 120)}`,
        `E-mail institucional: ${sanitizeTextForPrompt(userDoc?.email || params.requesterEmail || 'Não informado', 140)}`,
        `Perfil / Cargo: ${sanitizeTextForPrompt(userDoc?.tipo || userDoc?.role || params.requesterRole || 'utilizador', 40)}`,
        `Instituição (tenant_id): ${sanitizeTextForPrompt(userDoc?.tenant_id || params.tenantId, 80)}`,
        escolaId
          ? `Unidade / Escola vinculada: ${sanitizeTextForPrompt(schoolName || escolaId, 120)} (${escolaId})`
          : 'Unidade / Escola vinculada: Nível institucional geral',
      ];
      contextBlocks.push({
        key: 'acessar_dados_solicitante',
        title: 'DADOS DO UTILIZADOR SOLICITANTE (SOLICITAÇÃO ACTIVA)',
        content: lines.join('\n'),
      });
      usedCapabilities.push('acessar_dados_solicitante');
    }
  }

  // 4. Verificar conta e estado da subscrição do utilizador / instituição
  if (isEnabled('verificar_conta_usuario')) {
    if (!canAccessRequesterScoped) {
      skippedCapabilities.push({
        key: 'verificar_conta_usuario',
        reason: 'Disponível apenas quando receber uma solicitação activa do utilizador solicitante.',
      });
    } else {
      const accountActive = userDoc ? userDoc.ativo !== false : true;
      const lines = [
        `Conta do utilizador encontrada na base de dados: ${userDoc ? 'Sim' : 'Não localizada por ID/e-mail'}`,
        `Estado da conta do utilizador: ${accountActive ? 'Activa' : 'Inactiva / Bloqueada'}`,
        `Último acesso registado: ${sanitizeTextForPrompt(userDoc?.ultimo_login || userDoc?.updated_at || 'Sem registo recente', 60)}`,
      ];

      if (tenantDoc) {
        const expired = isTenantSubscriptionExpired(tenantDoc);
        const daysLeft = getTenantDaysRemaining(tenantDoc);
        const expiryStr = getSubscriptionExpiryDateString(tenantDoc);
        lines.push(`Instituição: ${sanitizeTextForPrompt(tenantDoc.nome || tenantDoc.id, 120)}`);
        lines.push(`Estado da instituição: ${sanitizeTextForPrompt(tenantDoc.status || 'ativo', 40)}`);
        lines.push(`Plano contratado: ${sanitizeTextForPrompt(tenantDoc.plano_nome || tenantDoc.plano_id || 'plano-basico', 60)}`);
        lines.push(`Data de vencimento/renovação: ${expiryStr || 'Não definida'}`);
        lines.push(
          `Situação de subscrição: ${
            expired
              ? 'EXPIRADA (gravação, eliminação e pedidos de assistência bloqueados até renovação)'
              : daysLeft !== null
              ? `Vigente (${daysLeft} dia(s) restante(s))`
              : 'Vigente'
          }`
        );
      }

      contextBlocks.push({
        key: 'verificar_conta_usuario',
        title: 'VERIFICAÇÃO DE CONTA E SUBSCRIÇÃO DO UTILIZADOR',
        content: lines.join('\n'),
      });
      usedCapabilities.push('verificar_conta_usuario');
    }
  }

  // 5. Permissões e módulos do utilizador
  if (isEnabled('consultar_permissoes_modulos')) {
    if (!canAccessRequesterScoped) {
      skippedCapabilities.push({
        key: 'consultar_permissoes_modulos',
        reason: 'Disponível apenas quando receber uma solicitação activa do utilizador solicitante.',
      });
    } else {
      const roleStr = String(userDoc?.tipo || userDoc?.role || params.requesterRole || 'utilizador').toLowerCase();
      const moduloAcessos =
        userDoc?.modulo_acessos && typeof userDoc.modulo_acessos === 'object'
          ? (userDoc.modulo_acessos as Record<string, any>)
          : null;

      const lines = [`Perfil atribuído: ${roleStr}`];
      if (moduloAcessos) {
        const enabledMods = Object.entries(moduloAcessos)
          .filter(([, cfg]) => cfg && cfg.habilitado !== false && cfg.acoes?.visualizar !== false)
          .map(([modKey, cfg]) => {
            const acoes = cfg?.acoes
              ? Object.entries(cfg.acoes)
                  .filter(([, v]) => Boolean(v))
                  .map(([k]) => k)
                  .join(',')
              : 'visualizar';
            return `${modKey} [${acoes}]`;
          });
        lines.push(
          enabledMods.length > 0
            ? `Módulos habilitados na conta (${enabledMods.length}): ${enabledMods.slice(0, 15).join('; ')}`
            : 'Nenhum módulo personalizado activo na conta (recorre às permissões padrão do perfil).'
        );
      } else {
        const defaultCat = DEFAULT_CATEGORIES.find((c) => c.codigo.toLowerCase() === roleStr);
        lines.push(
          defaultCat
            ? `Categoria padrão aplicável: ${defaultCat.nome} — ${defaultCat.descricao}`
            : 'Sem matriz personalizada (usa permissões padrão do perfil institucional).'
        );
      }

      contextBlocks.push({
        key: 'consultar_permissoes_modulos',
        title: 'PERMISSÕES E MÓDULOS DO SOLICITANTE',
        content: lines.join('\n'),
      });
      usedCapabilities.push('consultar_permissoes_modulos');
    }
  }

  // 6. Histórico de solicitações anteriores do solicitante
  if (isEnabled('consultar_historico_solicitacoes')) {
    if (!canAccessRequesterScoped) {
      skippedCapabilities.push({
        key: 'consultar_historico_solicitacoes',
        reason: 'Disponível apenas quando receber uma solicitação activa do utilizador solicitante.',
      });
    } else {
      const effectiveRequesterId = params.requesterId || (userDoc?.id ? String(userDoc.id) : '');
      const effectiveEmail = (params.requesterEmail || userDoc?.email || '').trim().toLowerCase();
      if (effectiveRequesterId || effectiveEmail) {
        try {
          const db = getFirestoreInstance();
          let q: any = db.collection('support_tickets');
          if (params.tenantId && params.tenantId !== 'global') {
            q = q.where('tenant_id', '==', params.tenantId);
          }
          q = effectiveRequesterId
            ? q.where('solicitante_id', '==', effectiveRequesterId)
            : q.where('solicitante_email', '==', effectiveEmail);
          const tSnap = await q.limit(12).get();

          const previous = tSnap.docs
            .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
            .filter((t: any) => t.id !== params.currentTicketId)
            .sort((a: any, b: any) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
            .slice(0, 5);

          const histText =
            previous.length > 0
              ? previous
                  .map(
                    (t: any) =>
                      `- ${sanitizeTextForPrompt(t.codigo || t.id, 32)} [${sanitizeTextForPrompt(t.estado, 24)} · ${sanitizeTextForPrompt(t.categoria, 32)}]: "${sanitizeTextForPrompt(t.assunto, 120)}"`
                  )
                  .join('\n')
              : 'O solicitante não possui solicitações anteriores registadas nesta instituição.';

          contextBlocks.push({
            key: 'consultar_historico_solicitacoes',
            title: 'HISTÓRICO DE SOLICITAÇÕES ANTERIORES DO SOLICITANTE',
            content: histText,
          });
          usedCapabilities.push('consultar_historico_solicitacoes');
        } catch {
          // ignore read error
        }
      }
    }
  }

  // 7. Estado de faturação e pagamentos da instituição
  if (isEnabled('consultar_faturacao_instituicao') && params.tenantId && params.tenantId !== 'global') {
    try {
      const db = getFirestoreInstance();
      const paySnap = await db.collection('pagamentos').where('tenant_id', '==', params.tenantId).limit(20).get();
      const allPays = paySnap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const paid = allPays.filter((p: any) => normalizePaymentStatus(p.status) === 'pago');
      const pending = allPays.filter((p: any) => normalizePaymentStatus(p.status) === 'pendente');
      const overdue = allPays.filter((p: any) => normalizePaymentStatus(p.status) === 'atrasado');

      const lines = [
        `Resumo financeiro da instituição (${params.tenantId}): ${paid.length} pago(s), ${pending.length} pendente(s), ${overdue.length} em atraso.`,
      ];
      if (tenantDoc) {
        lines.push(`Vencimento da assinatura: ${getSubscriptionExpiryDateString(tenantDoc) || 'Não definido'} | Estado: ${tenantDoc.status || 'ativo'}`);
      }
      const recent = allPays
        .sort((a: any, b: any) => String(b.data_vencimento || '').localeCompare(String(a.data_vencimento || '')))
        .slice(0, 4);
      for (const p of recent) {
        lines.push(
          `- Fatura ${sanitizeTextForPrompt(p.id, 24)}: valor=${Number(p.valor || 0)}, estado=${sanitizeTextForPrompt(p.status, 24)}, vencimento=${sanitizeTextForPrompt(p.data_vencimento || '-', 20)}, método=${sanitizeTextForPrompt(p.metodo || '-', 30)}`
        );
      }
      contextBlocks.push({
        key: 'consultar_faturacao_instituicao',
        title: 'ESTADO DE FATURAÇÃO DA INSTITUIÇÃO',
        content: lines.join('\n'),
      });
      usedCapabilities.push('consultar_faturacao_instituicao');
    } catch {
      // ignore read error
    }
  }

  // 8. Estrutura académica e unidades do tenant
  if (isEnabled('consultar_estrutura_academica') && params.tenantId && params.tenantId !== 'global') {
    try {
      const db = getFirestoreInstance();
      const [escSnap, cfgSnap] = await Promise.all([
        db.collection('escolas').where('tenant_id', '==', params.tenantId).limit(30).get(),
        db.collection('configuracoes').where('tenant_id', '==', params.tenantId).limit(5).get(),
      ]);

      const activeSchools = escSnap.docs
        .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
        .filter((s: any) => !s.deleted_at && s.ativo !== false);
      const cfg = cfgSnap.empty ? null : cfgSnap.docs[0].data() || {};

      const lines = [
        `Unidades / Escolas activas (${activeSchools.length}): ${
          activeSchools.length > 0
            ? activeSchools
                .slice(0, 8)
                .map((s: any) => sanitizeTextForPrompt(s.nome || s.id, 60))
                .join(', ')
            : 'Nenhuma unidade activa registada'
        }`,
      ];
      if (tenantDoc?.tipoInstituicao) {
        lines.push(`Tipo de instituição: ${sanitizeTextForPrompt(tenantDoc.tipoInstituicao, 40)}`);
      }
      if (cfg) {
        lines.push(
          `Configurações: ano lectivo=${sanitizeTextForPrompt(cfg.ano_letivo_atual || cfg.ano_lectivo || '-', 20)}, moeda=${sanitizeTextForPrompt(cfg.moeda_padrao || 'MZN', 10)}`
        );
      }

      contextBlocks.push({
        key: 'consultar_estrutura_academica',
        title: 'ESTRUTURA ACADÉMICA E UNIDADES DO TENANT',
        content: lines.join('\n'),
      });
      usedCapabilities.push('consultar_estrutura_academica');
    } catch {
      // ignore read error
    }
  }

  // Ensure deterministic label lookup check (keep unused import clean if needed)
  void AI_CAPABILITIES_CATALOG;

  return {
    capabilities,
    contextBlocks,
    usedCapabilities,
    skippedCapabilities,
  };
}
