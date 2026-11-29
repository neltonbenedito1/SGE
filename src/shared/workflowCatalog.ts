/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Catálogo centralizado de nós do Estúdio de Automações n8n (SGE).
 * Partilhado entre frontend (paleta, inspector, canvas) e backend (validação e execução).
 */

import type {
  N8nWorkflowDefinition,
  N8nWorkflowNodeCategory,
  N8nWorkflowNodeType,
  TenantPlanTier,
} from '../types';

export interface WorkflowNodeCatalogItem {
  type: N8nWorkflowNodeType;
  category: N8nWorkflowNodeCategory;
  label: string;
  subtitle: string;
  description: string;
  iconKey:
    | 'ticket'
    | 'webhook'
    | 'clock'
    | 'form'
    | 'mail'
    | 'play'
    | 'git_branch'
    | 'route'
    | 'git_merge'
    | 'timer'
    | 'repeat'
    | 'filter'
    | 'bot'
    | 'cpu'
    | 'history'
    | 'tags'
    | 'scan_text'
    | 'file_text'
    | 'book'
    | 'database'
    | 'search'
    | 'send'
    | 'user_check'
    | 'plus_square'
    | 'ticket_check'
    | 'bell'
    | 'message_square'
    | 'globe'
    | 'plug'
    | 'table'
    | 'workflow'
    | 'code'
    | 'sliders'
    | 'calendar'
    | 'sticky_note';
  outputs: string[];
  minPlan: TenantPlanTier;
  defaultParams: Record<string, any>;
}

export interface WorkflowCategoryMeta {
  id: N8nWorkflowNodeCategory;
  label: string;
  accentHex: string;
  badgeClass: string;
  stripeClass: string;
  iconBgClass: string;
}

export const WORKFLOW_CATEGORIES: WorkflowCategoryMeta[] = [
  {
    id: 'trigger',
    label: 'Gatilhos',
    accentHex: '#10b981',
    badgeClass: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35',
    stripeClass: 'bg-emerald-500',
    iconBgClass: 'bg-emerald-500/20 text-emerald-300',
  },
  {
    id: 'logic',
    label: 'Lógica',
    accentHex: '#8b5cf6',
    badgeClass: 'text-violet-300 bg-violet-500/15 border-violet-500/35',
    stripeClass: 'bg-violet-500',
    iconBgClass: 'bg-violet-500/20 text-violet-300',
  },
  {
    id: 'ai',
    label: 'IA',
    accentHex: '#3b82f6',
    badgeClass: 'text-blue-300 bg-blue-500/15 border-blue-500/35',
    stripeClass: 'bg-blue-500',
    iconBgClass: 'bg-blue-500/20 text-blue-300',
  },
  {
    id: 'knowledge',
    label: 'Conhecimento',
    accentHex: '#14b8a6',
    badgeClass: 'text-teal-300 bg-teal-500/15 border-teal-500/35',
    stripeClass: 'bg-teal-500',
    iconBgClass: 'bg-teal-500/20 text-teal-300',
  },
  {
    id: 'action',
    label: 'Acções',
    accentHex: '#f59e0b',
    badgeClass: 'text-amber-300 bg-amber-500/15 border-amber-500/35',
    stripeClass: 'bg-amber-500',
    iconBgClass: 'bg-amber-500/20 text-amber-300',
  },
  {
    id: 'integration',
    label: 'Integrações',
    accentHex: '#ec4899',
    badgeClass: 'text-pink-300 bg-pink-500/15 border-pink-500/35',
    stripeClass: 'bg-pink-500',
    iconBgClass: 'bg-pink-500/20 text-pink-300',
  },
  {
    id: 'utility',
    label: 'Utilitários',
    accentHex: '#64748b',
    badgeClass: 'text-slate-300 bg-slate-500/15 border-slate-500/35',
    stripeClass: 'bg-slate-400',
    iconBgClass: 'bg-slate-500/20 text-slate-300',
  },
];

export const WORKFLOW_CATEGORY_MAP: Record<N8nWorkflowNodeCategory, WorkflowCategoryMeta> = WORKFLOW_CATEGORIES.reduce(
  (acc, c) => {
    acc[c.id] = c;
    return acc;
  },
  {} as Record<N8nWorkflowNodeCategory, WorkflowCategoryMeta>
);

export const WORKFLOW_NODE_CATALOG: WorkflowNodeCatalogItem[] = [
  // ============================================================================
  // GATILHOS
  // ============================================================================
  {
    type: 'ticket_trigger',
    category: 'trigger',
    label: 'Ticket / Chat Trigger',
    subtitle: 'Evento de ticket SGE',
    description: 'Inicia o fluxo quando um ticket ou mensagem de suporte é aberto ou actualizado.',
    iconKey: 'ticket',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { event: 'ticket_created_or_replied', channel: 'portal' },
  },
  {
    type: 'webhook_trigger',
    category: 'trigger',
    label: 'Webhook',
    subtitle: 'Chamada HTTP de entrada',
    description: 'Recebe pedidos HTTP POST assinados via HMAC-SHA256 a partir de sistemas externos.',
    iconKey: 'webhook',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { httpMethod: 'POST', path: '/sge-support-hook', requireSignature: true },
  },
  {
    type: 'schedule_trigger',
    category: 'trigger',
    label: 'Agendador (Cron)',
    subtitle: 'Execução periódica',
    description: 'Executa o fluxo automaticamente em intervalos programados ou expressão Cron.',
    iconKey: 'clock',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { intervalMinutes: 15, cronExpression: '*/15 * * * *' },
  },
  {
    type: 'form_trigger',
    category: 'trigger',
    label: 'Formulário',
    subtitle: 'Submissão de formulário',
    description: 'Inicia a automação ao receber submissões estruturadas do portal da instituição.',
    iconKey: 'form',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { formId: 'suporte-geral', fields: 'assunto,mensagem,categoria' },
  },
  {
    type: 'email_trigger',
    category: 'trigger',
    label: 'E-mail Recebido',
    subtitle: 'Caixa de entrada IMAP/Webhook',
    description: 'Activa o fluxo sempre que um novo correio electrónico chega à fila de suporte.',
    iconKey: 'mail',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { mailbox: 'suporte@instituicao.mz', subjectFilter: '' },
  },
  {
    type: 'manual_trigger',
    category: 'trigger',
    label: 'Trigger Manual',
    subtitle: 'Execução sob pedido',
    description: 'Permite executar o fluxo manualmente para depuração e testes operacionais.',
    iconKey: 'play',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { label: 'Execução manual' },
  },

  // ============================================================================
  // LÓGICA
  // ============================================================================
  {
    type: 'if_condition',
    category: 'logic',
    label: 'If / Condição',
    subtitle: 'Ramificação booleana',
    description: 'Encaminha o fluxo para Verdadeiro ou Falso conforme uma expressão avaliada.',
    iconKey: 'git_branch',
    outputs: ['true', 'false'],
    minPlan: 'basico',
    defaultParams: { leftValue: '{{$json.faq_count}}', operator: 'gt', rightValue: '0' },
  },
  {
    type: 'switch_router',
    category: 'logic',
    label: 'Switch',
    subtitle: 'Múltiplos caminhos',
    description: 'Distribui o fluxo por vários ramos (Caso 1, Caso 2, Caso contrário).',
    iconKey: 'route',
    outputs: ['case_0', 'case_1', 'fallback'],
    minPlan: 'basico',
    defaultParams: {
      rules: [
        { leftValue: '{{$json.classificacao}}', operator: 'equals', rightValue: 'financeiro' },
        { leftValue: '{{$json.classificacao}}', operator: 'equals', rightValue: 'academico' },
      ],
    },
  },
  {
    type: 'merge_nodes',
    category: 'logic',
    label: 'Merge',
    subtitle: 'Unir ramos',
    description: 'Consolida múltiplos ramos paralelos antes de prosseguir para o passo seguinte.',
    iconKey: 'git_merge',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { mode: 'append' },
  },
  {
    type: 'wait_delay',
    category: 'logic',
    label: 'Esperar',
    subtitle: 'Pausa temporizada',
    description: 'Suspende a execução durante alguns milissegundos ou segundos antes de avançar.',
    iconKey: 'timer',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { delayMs: 250 },
  },
  {
    type: 'loop_items',
    category: 'logic',
    label: 'Loop',
    subtitle: 'Iterar itens',
    description: 'Percorre listas de registos em lotes controlados até concluir a iteração.',
    iconKey: 'repeat',
    outputs: ['item', 'done'],
    minPlan: 'pro',
    defaultParams: { itemsField: '{{$json.artigos_faq}}', batchSize: 1, maxIterations: 10 },
  },
  {
    type: 'filter_items',
    category: 'logic',
    label: 'Filtro de Dados',
    subtitle: 'Filtrar execução',
    description: 'Interrompe o ramo actual caso a condição configurada não seja satisfeita.',
    iconKey: 'filter',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { leftValue: '{{$json.confianca}}', operator: 'gte', rightValue: '0.5' },
  },

  // ============================================================================
  // IA
  // ============================================================================
  {
    type: 'ai_agent',
    category: 'ai',
    label: 'Agente IA',
    subtitle: 'Motor inteligente multi-modelo',
    description: 'Executa raciocínio com contexto FAQ, confiança calibrada e decisão de escalonamento.',
    iconKey: 'bot',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: {
      modelo: '',
      prompt_sistema: '',
      mensagem_usuario: '{{$json.mensagem}}',
    },
  },
  {
    type: 'gemini_llm',
    category: 'ai',
    label: 'Modelo de Linguagem (Gemini)',
    subtitle: 'Chamada directa LLM',
    description: 'Gera texto estruturado usando o modelo Gemini configurado na instituição ou servidor.',
    iconKey: 'cpu',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: {
      modelo: 'gemini-4-hydrogen',
      prompt_sistema: 'Responda com precisão em português de Moçambique (pt-MZ) com base no contexto.',
      mensagem_usuario: '{{$json.mensagem}}',
    },
  },
  {
    type: 'conversation_memory',
    category: 'ai',
    label: 'Memória de Conversa',
    subtitle: 'Janela de histórico',
    description: 'Carrega ou actualiza os últimos turnos da conversa no contexto do agente.',
    iconKey: 'history',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { windowSize: 8, sessionKey: '{{$json.ticket_id}}' },
  },
  {
    type: 'text_classifier',
    category: 'ai',
    label: 'Classificador de Intenção',
    subtitle: 'Categorizar pedido',
    description: 'Classifica o assunto e mensagem por departamento, urgência ou intenção.',
    iconKey: 'tags',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: {
      inputField: '{{$json.mensagem}}',
      categories: [
        { label: 'financeiro', keywords: 'propina, pagamento, recibo, factura, taxa' },
        { label: 'academico', keywords: 'nota, pauta, matrícula, turma, exame' },
        { label: 'suporte_tecnico', keywords: 'erro, acesso, senha, login, sistema' },
      ],
    },
  },
  {
    type: 'info_extractor',
    category: 'ai',
    label: 'Extractor de Informação',
    subtitle: 'Extracção estruturada',
    description: 'Extrai entidades como código de estudante, NUIT, telefone ou curso em JSON.',
    iconKey: 'scan_text',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: {
      inputField: '{{$json.mensagem}}',
      fields: 'codigo_estudante, telefone, curso, trimestre',
    },
  },
  {
    type: 'summarizer',
    category: 'ai',
    label: 'Resumo',
    subtitle: 'Síntese automática',
    description: 'Resume mensagens longas ou histórico do ticket em pontos concisos para a equipa.',
    iconKey: 'file_text',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { inputField: '{{$json.conversa}}', maxSentences: 3 },
  },

  // ============================================================================
  // CONHECIMENTO
  // ============================================================================
  {
    type: 'faq_search',
    category: 'knowledge',
    label: 'Consultar FAQ Autorizada',
    subtitle: 'Base FAQ do tenant',
    description: 'Pesquisa artigos publicados na FAQ marcados como utilizáveis pela IA no tenant.',
    iconKey: 'book',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { query: '{{$json.assunto}} {{$json.mensagem}}', limit: 5 },
  },
  {
    type: 'kb_search',
    category: 'knowledge',
    label: 'Base de Conhecimento',
    subtitle: 'Tutoriais e manuais',
    description: 'Consulta tutoriais institucionais e guias operacionais por palavras-chave.',
    iconKey: 'database',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { query: '{{$json.assunto}} {{$json.mensagem}}', limit: 5, includeTutorials: true },
  },
  {
    type: 'vector_search',
    category: 'knowledge',
    label: 'Pesquisa Vectorial',
    subtitle: 'Semântica avançada',
    description: 'Executa correspondência semântica ponderada nos documentos publicados do tenant.',
    iconKey: 'search',
    outputs: ['main'],
    minPlan: 'enterprise',
    defaultParams: { query: '{{$json.mensagem}}', topK: 4, minScore: 0.35 },
  },

  // ============================================================================
  // ACÇÕES
  // ============================================================================
  {
    type: 'respond_user',
    category: 'action',
    label: 'Responder ao Utilizador',
    subtitle: 'Publicar resposta final',
    description: 'Envia a resposta formatada ao solicitante no portal ou ticket SGE.',
    iconKey: 'send',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { responseTemplate: '{{$json.resposta}}', confidenceOverride: '' },
  },
  {
    type: 'escalate_human',
    category: 'action',
    label: 'Escalar para Fila Humana',
    subtitle: 'Transferir para equipa',
    description: 'Transfere o atendimento para um assistente humano e regista o motivo interno.',
    iconKey: 'user_check',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: {
      motivo: 'Solicitação requer análise por um assistente humano.',
      mensagem_cliente: 'A sua solicitação foi encaminhada para um especialista da nossa equipa de atendimento.',
    },
  },
  {
    type: 'create_ticket',
    category: 'action',
    label: 'Criar Ticket',
    subtitle: 'Novo registo de suporte',
    description: 'Prepara ou regista um novo ticket SGE associado ao tenant e departamento.',
    iconKey: 'plus_square',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { assunto: '{{$json.assunto}}', prioridade: 'normal', categoria: 'Geral' },
  },
  {
    type: 'update_ticket',
    category: 'action',
    label: 'Actualizar Ticket',
    subtitle: 'Prioridade e notas',
    description: 'Actualiza a prioridade, estado ou adiciona nota interna no ticket actual.',
    iconKey: 'ticket_check',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { prioridade: 'alta', nota_interna: 'Processado pelo fluxo visual n8n.' },
  },
  {
    type: 'send_notification',
    category: 'action',
    label: 'Enviar Notificação',
    subtitle: 'Alerta no portal',
    description: 'Emite uma notificação interna para o utilizador, supervisor ou administrador.',
    iconKey: 'bell',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { targetRole: 'super_admin', title: 'Alerta de Automação', message: '{{$json.assunto}}' },
  },
  {
    type: 'send_email',
    category: 'action',
    label: 'Enviar E-mail',
    subtitle: 'Fila SMTP do servidor',
    description: 'Envia mensagem electrónica através da fila SMTP segura do SGE.',
    iconKey: 'mail',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { to: '', subject: '{{$json.assunto}}', body: '{{$json.resposta}}' },
  },
  {
    type: 'send_whatsapp_sms',
    category: 'action',
    label: 'Enviar WhatsApp / SMS',
    subtitle: 'Mensageria móvel',
    description: 'Prepara ou envia aviso via gateway WhatsApp/SMS configurado na instituição.',
    iconKey: 'message_square',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { channel: 'whatsapp', to: '{{$json.telefone}}', message: '{{$json.resposta}}' },
  },

  // ============================================================================
  // INTEGRAÇÕES
  // ============================================================================
  {
    type: 'webhook_io',
    category: 'integration',
    label: 'Webhooks (Entrada / Saída)',
    subtitle: 'Webhook do tenant',
    description: 'Dispara ou recebe dados através de um webhook configurado para a instituição.',
    iconKey: 'webhook',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { direction: 'saida', webhookId: '', url: '', method: 'POST' },
  },
  {
    type: 'http_request',
    category: 'integration',
    label: 'HTTP Request',
    subtitle: 'API externa HTTPS',
    description: 'Executa pedidos REST HTTPS externos com protecção anti-SSRF activa no servidor.',
    iconKey: 'globe',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { method: 'POST', url: '', headersJson: '{}', bodyJson: '' },
  },
  {
    type: 'plugin_extension',
    category: 'integration',
    label: 'Plugins / Extensões',
    subtitle: 'Conector do tenant',
    description: 'Invoca um plugin ou extensão autorizada e registada para o tenant actual.',
    iconKey: 'plug',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { pluginId: '', action: 'sync', payloadJson: '{}' },
  },
  {
    type: 'google_sheets',
    category: 'integration',
    label: 'Google Sheets',
    subtitle: 'Folha de cálculo',
    description: 'Regista ou consulta linhas numa folha de cálculo configurada via integração.',
    iconKey: 'table',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { spreadsheetId: '', sheetName: 'Atendimentos', operation: 'append' },
  },
  {
    type: 'external_n8n',
    category: 'integration',
    label: 'n8n Externo (Executar Workflow)',
    subtitle: 'Instância n8n remota',
    description: 'Delega sub-rotina para um workflow n8n externo via HTTPS assinado (opcional).',
    iconKey: 'workflow',
    outputs: ['main'],
    minPlan: 'enterprise',
    defaultParams: { url: '', workflowId: '', waitForResponse: true },
  },

  // ============================================================================
  // UTILITÁRIOS
  // ============================================================================
  {
    type: 'code_js',
    category: 'utility',
    label: 'Código (JS)',
    subtitle: 'Sandbox JavaScript',
    description: 'Executa transformações em JavaScript isolado sem acesso ao sistema operativo.',
    iconKey: 'code',
    outputs: ['main'],
    minPlan: 'pro',
    defaultParams: { jsCode: 'return { ...$json, processado_js: true };' },
  },
  {
    type: 'edit_fields',
    category: 'utility',
    label: 'Definir Variável',
    subtitle: 'Atribuir campos JSON',
    description: 'Define ou substitui variáveis no objecto $json para utilização nos nós seguintes.',
    iconKey: 'sliders',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: { assignments: [{ name: 'canal_origem', value: 'sge_n8n' }] },
  },
  {
    type: 'format_date',
    category: 'utility',
    label: 'Formatar Data',
    subtitle: 'Fuso África/Maputo',
    description: 'Converte timestamps e datas para formato legível pt-MZ (Africa/Maputo).',
    iconKey: 'calendar',
    outputs: ['main'],
    minPlan: 'basico',
    defaultParams: {
      inputDate: '{{$json.triggered_at}}',
      outputField: 'data_formatada',
      timezone: 'Africa/Maputo',
      format: 'DD/MM/YYYY HH:mm',
    },
  },
  {
    type: 'sticky_note',
    category: 'utility',
    label: 'Nota / Comentário',
    subtitle: 'Anotação visual no canvas',
    description: 'Adiciona documentação visual ao diagrama sem interferir na execução do fluxo.',
    iconKey: 'sticky_note',
    outputs: [],
    minPlan: 'basico',
    defaultParams: { text: 'Documentação da etapa do fluxo de suporte.', color: 'amber' },
  },
];

export const WORKFLOW_NODE_MAP: Record<N8nWorkflowNodeType, WorkflowNodeCatalogItem> = WORKFLOW_NODE_CATALOG.reduce(
  (acc, item) => {
    acc[item.type] = item;
    return acc;
  },
  {} as Record<N8nWorkflowNodeType, WorkflowNodeCatalogItem>
);

export const PLAN_RANK: Record<TenantPlanTier, number> = {
  basico: 1,
  pro: 2,
  enterprise: 3,
};

export function resolveTenantPlanTier(planoId?: string, planoNome?: string): TenantPlanTier {
  const raw = `${planoId || ''} ${planoNome || ''}`.toLowerCase();
  if (!raw.trim() || raw.includes('global') || raw.includes('enterprise') || raw.includes('plus') || raw.includes('ilimitado')) {
    return 'enterprise';
  }
  if (raw.includes('pro') || raw.includes('profissional')) {
    return 'pro';
  }
  return 'basico';
}

export function getPlanDisplayLabel(tier: TenantPlanTier): string {
  if (tier === 'enterprise') return 'Plano Plus';
  if (tier === 'pro') return 'Plano Pro';
  return 'Plano Básico';
}

export function isNodeAllowedForPlan(item: WorkflowNodeCatalogItem, tenantTier: TenantPlanTier): boolean {
  return PLAN_RANK[tenantTier] >= PLAN_RANK[item.minPlan];
}

export function getCategoryMeta(type: N8nWorkflowNodeType): WorkflowCategoryMeta {
  const item = WORKFLOW_NODE_MAP[type];
  return WORKFLOW_CATEGORY_MAP[item?.category || 'utility'];
}

export const WORKFLOW_JSON_VARIABLES: Array<{ expr: string; label: string; desc: string }> = [
  { expr: '{{$json.assunto}}', label: 'Assunto', desc: 'Assunto do ticket ou teste' },
  { expr: '{{$json.mensagem}}', label: 'Mensagem', desc: 'Mensagem recebida do utilizador' },
  { expr: '{{$json.conversa}}', label: 'Conversa', desc: 'Histórico textual da conversa' },
  { expr: '{{$json.ticket_id}}', label: 'ID Ticket', desc: 'Identificador do ticket SGE' },
  { expr: '{{$json.codigo}}', label: 'Código Ticket', desc: 'Código público (ex.: SUP-2026-0001)' },
  { expr: '{{$json.tenant_id}}', label: 'ID Tenant', desc: 'Identificador da instituição' },
  { expr: '{{$json.role}}', label: 'Perfil', desc: 'Perfil do solicitante no portal' },
  { expr: '{{$json.faq_count}}', label: 'Total FAQ', desc: 'Artigos encontrados na FAQ' },
  { expr: '{{$json.resposta}}', label: 'Resposta IA', desc: 'Texto gerado pelo nó Agente IA' },
  { expr: '{{$json.confianca}}', label: 'Confiança', desc: 'Pontuação de 0 a 1' },
  { expr: '{{$json.escalonar_humano}}', label: 'Escalonar', desc: 'Booleano de escalonamento' },
  { expr: '{{$json.classificacao}}', label: 'Classificação', desc: 'Categoria detectada pelo classificador' },
];

export function createDefaultN8nTemplate(agentName: string, model: string): N8nWorkflowDefinition {
  return {
    version: 1,
    name: `Automação · ${agentName}`,
    active: false,
    triggerMode: 'ticket',
    nodes: [
      {
        id: 'n_trigger',
        type: 'ticket_trigger',
        name: 'Novo Ticket / Mensagem',
        position: { x: 40, y: 170 },
        parameters: { event: 'ticket_created_or_replied', channel: 'portal' },
      },
      {
        id: 'n_faq',
        type: 'faq_search',
        name: 'Consultar FAQ Autorizada',
        position: { x: 320, y: 170 },
        parameters: { query: '{{$json.assunto}} {{$json.mensagem}}', limit: 5 },
      },
      {
        id: 'n_ai',
        type: 'ai_agent',
        name: 'Agente IA SGE',
        position: { x: 600, y: 170 },
        parameters: { modelo: model, prompt_sistema: '', mensagem_usuario: '{{$json.mensagem}}' },
      },
      {
        id: 'n_if',
        type: 'if_condition',
        name: 'Escalonar para Humano?',
        position: { x: 880, y: 170 },
        parameters: { leftValue: '{{$json.escalonar_humano}}', operator: 'equals', rightValue: 'true' },
      },
      {
        id: 'n_escalate',
        type: 'escalate_human',
        name: 'Escalar para Fila Humana',
        position: { x: 1170, y: 70 },
        parameters: {
          motivo: 'Encaminhado pela regra condicional do fluxo n8n.',
          mensagem_cliente: 'A sua solicitação foi encaminhada para um especialista da nossa equipa de atendimento.',
        },
      },
      {
        id: 'n_respond',
        type: 'respond_user',
        name: 'Responder ao Utilizador',
        position: { x: 1170, y: 270 },
        parameters: { responseTemplate: '{{$json.resposta}}' },
      },
    ],
    connections: [
      { id: 'c1', sourceNodeId: 'n_trigger', sourceOutput: 'main', targetNodeId: 'n_faq', targetInput: 'main' },
      { id: 'c2', sourceNodeId: 'n_faq', sourceOutput: 'main', targetNodeId: 'n_ai', targetInput: 'main' },
      { id: 'c3', sourceNodeId: 'n_ai', sourceOutput: 'main', targetNodeId: 'n_if', targetInput: 'main' },
      { id: 'c4', sourceNodeId: 'n_if', sourceOutput: 'true', targetNodeId: 'n_escalate', targetInput: 'main' },
      { id: 'c5', sourceNodeId: 'n_if', sourceOutput: 'false', targetNodeId: 'n_respond', targetInput: 'main' },
    ],
    settings: {
      timezone: 'Africa/Maputo',
      executionTimeoutSec: 30,
      saveExecutionLogs: true,
    },
  };
}
