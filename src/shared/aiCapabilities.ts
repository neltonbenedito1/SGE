/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared catalog, defaults, and normalization helpers for AI Support Agent
 * access capabilities & context permissions.
 */

export type AiCapabilityKey =
  | 'usar_codigo_sistema'
  | 'acessar_logs_sistema'
  | 'acessar_dados_solicitante'
  | 'verificar_conta_usuario'
  | 'consultar_historico_solicitacoes'
  | 'consultar_faturacao_instituicao'
  | 'consultar_estrutura_academica'
  | 'consultar_permissoes_modulos';

export interface SupportAiCapabilities {
  usar_codigo_sistema: boolean;
  acessar_logs_sistema: boolean;
  acessar_dados_solicitante: boolean;
  verificar_conta_usuario: boolean;
  consultar_historico_solicitacoes: boolean;
  consultar_faturacao_instituicao: boolean;
  consultar_estrutura_academica: boolean;
  consultar_permissoes_modulos: boolean;
}

export type AiCapabilityCategory = 'sistema' | 'solicitante' | 'instituicao';

export interface AiCapabilityDefinition {
  key: AiCapabilityKey;
  label: string;
  shortLabel: string;
  category: AiCapabilityCategory;
  categoryLabel: string;
  description: string;
  scopeBadge: string;
  requiresRequester: boolean;
}

export const DEFAULT_AI_CAPABILITIES: SupportAiCapabilities = {
  usar_codigo_sistema: true,
  acessar_logs_sistema: false,
  acessar_dados_solicitante: true,
  verificar_conta_usuario: true,
  consultar_historico_solicitacoes: true,
  consultar_faturacao_instituicao: false,
  consultar_estrutura_academica: false,
  consultar_permissoes_modulos: true,
};

export const AI_CAPABILITY_CATEGORIES: Array<{ id: AiCapabilityCategory; label: string; subtitle: string }> = [
  {
    id: 'sistema',
    label: 'Sistema, Código e Diagnóstico',
    subtitle: 'Permite compreender funcionalidades do SGE e diagnosticar falhas técnicas sem expor segredos.',
  },
  {
    id: 'solicitante',
    label: 'Conta e Dados do Solicitante',
    subtitle: 'Activado exclusivamente quando existir uma solicitação activa enviada pelo próprio utilizador.',
  },
  {
    id: 'instituicao',
    label: 'Contexto da Instituição (Tenant)',
    subtitle: 'Leitura restrita ao tenant da solicitação para apoiar dúvidas administrativas e académicas.',
  },
];

export const AI_CAPABILITIES_CATALOG: AiCapabilityDefinition[] = [
  {
    key: 'usar_codigo_sistema',
    label: 'Usar código e documentação do sistema como base',
    shortLabel: 'Código do Sistema',
    category: 'sistema',
    categoryLabel: 'Sistema, Código e Diagnóstico',
    description:
      'Consulta a estrutura real de módulos, fluxos, regras académicas e ecrãs do SGE (somente leitura) para formular respostas rigorosas sobre como usar a plataforma.',
    scopeBadge: 'Somente leitura · Sem segredos',
    requiresRequester: false,
  },
  {
    key: 'acessar_logs_sistema',
    label: 'Acessar logs e erros recentes do sistema',
    shortLabel: 'Logs do Sistema',
    category: 'sistema',
    categoryLabel: 'Sistema, Código e Diagnóstico',
    description:
      'Consulta registos recentes de auditoria e erros técnicos da instituição do pedido para identificar causas de falhas relatadas pelo utilizador.',
    scopeBadge: 'Escopo do tenant · Sem tokens',
    requiresRequester: false,
  },
  {
    key: 'acessar_dados_solicitante',
    label: 'Acesso a dados do utilizador solicitante',
    shortLabel: 'Dados do Solicitante',
    category: 'solicitante',
    categoryLabel: 'Conta e Dados do Solicitante',
    description:
      'Lê nome, perfil, unidade/escola vinculada e e-mail institucional do autor do pedido exclusivamente quando receber uma solicitação deste.',
    scopeBadge: 'Apenas mediante solicitação',
    requiresRequester: true,
  },
  {
    key: 'verificar_conta_usuario',
    label: 'Verificar conta, estado e subscrição do utilizador',
    shortLabel: 'Estado da Conta',
    category: 'solicitante',
    categoryLabel: 'Conta e Dados do Solicitante',
    description:
      'Verifica se a conta do solicitante está activa, último acesso e se a subscrição da instituição está vigente ou expirada para diagnosticar bloqueios.',
    scopeBadge: 'Apenas mediante solicitação',
    requiresRequester: true,
  },
  {
    key: 'consultar_permissoes_modulos',
    label: 'Verificar permissões e acesso a módulos do utilizador',
    shortLabel: 'Permissões & Módulos',
    category: 'solicitante',
    categoryLabel: 'Conta e Dados do Solicitante',
    description:
      'Inspecciona o papel e permissões de módulos atribuídos ao solicitante para explicar por que determinada funcionalidade está visível ou bloqueada.',
    scopeBadge: 'Apenas mediante solicitação',
    requiresRequester: true,
  },
  {
    key: 'consultar_historico_solicitacoes',
    label: 'Consultar histórico de solicitações anteriores do solicitante',
    shortLabel: 'Histórico de Pedidos',
    category: 'solicitante',
    categoryLabel: 'Conta e Dados do Solicitante',
    description:
      'Consulta pedidos anteriores abertos pelo mesmo solicitante na instituição para manter continuidade e contexto na resposta.',
    scopeBadge: 'Apenas mediante solicitação',
    requiresRequester: true,
  },
  {
    key: 'consultar_faturacao_instituicao',
    label: 'Consultar estado de faturação e pagamentos da instituição',
    shortLabel: 'Faturação do Tenant',
    category: 'instituicao',
    categoryLabel: 'Contexto da Instituição (Tenant)',
    description:
      'Verifica pagamentos liquidados, pendentes ou vencidos da assinatura SaaS da instituição para responder dúvidas sobre renovação e mensalidades.',
    scopeBadge: 'Escopo do tenant · Resumo financeiro',
    requiresRequester: false,
  },
  {
    key: 'consultar_estrutura_academica',
    label: 'Consultar unidades, regime e configuração académica do tenant',
    shortLabel: 'Estrutura Académica',
    category: 'instituicao',
    categoryLabel: 'Contexto da Instituição (Tenant)',
    description:
      'Lê tipo de instituição (escola/instituto/universidade), unidades escolares activas, ano lectivo e parâmetros gerais para personalizar instruções.',
    scopeBadge: 'Escopo do tenant · Metadados',
    requiresRequester: false,
  },
];

export function normalizeAiCapabilities(
  raw?: Partial<SupportAiCapabilities> | Record<string, unknown> | null
): SupportAiCapabilities {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const result: SupportAiCapabilities = { ...DEFAULT_AI_CAPABILITIES };
  for (const def of AI_CAPABILITIES_CATALOG) {
    if (typeof source[def.key] === 'boolean') {
      result[def.key] = Boolean(source[def.key]);
    }
  }
  return result;
}

export function countEnabledCapabilities(
  raw?: Partial<SupportAiCapabilities> | null
): number {
  const normalized = normalizeAiCapabilities(raw);
  return AI_CAPABILITIES_CATALOG.filter((def) => normalized[def.key]).length;
}

export function getEnabledCapabilityDefinitions(
  raw?: Partial<SupportAiCapabilities> | null
): AiCapabilityDefinition[] {
  const normalized = normalizeAiCapabilities(raw);
  return AI_CAPABILITIES_CATALOG.filter((def) => normalized[def.key]);
}
