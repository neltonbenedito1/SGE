import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  AI_CAPABILITIES_CATALOG,
  DEFAULT_AI_CAPABILITIES,
  countEnabledCapabilities,
  getEnabledCapabilityDefinitions,
  normalizeAiCapabilities,
  type SupportAiCapabilities,
} from '../src/shared/aiCapabilities';
import {
  SupportAiAgentCreateSchema,
  SupportAiAgentUpdateSchema,
  SupportAiCapabilitiesSchema,
  SupportAiSandboxTestSchema,
} from '../src/shared/schemas';

const store = new Map<string, Map<string, any>>();

function getColMap(col: string): Map<string, any> {
  let m = store.get(col);
  if (!m) {
    m = new Map<string, any>();
    store.set(col, m);
  }
  return m;
}

function makeDocRef(col: string, id: string): any {
  return {
    id,
    path: `${col}/${id}`,
    async get() {
      const data = getColMap(col).get(id);
      return {
        id,
        exists: data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    async set(data: any, options?: { merge?: boolean }) {
      const m = getColMap(col);
      if (options?.merge && m.has(id)) {
        m.set(id, { ...m.get(id), ...structuredClone(data) });
      } else {
        m.set(id, structuredClone(data));
      }
    },
    async update(data: any) {
      const m = getColMap(col);
      const prev = m.get(id) || {};
      m.set(id, { ...prev, ...structuredClone(data) });
    },
    async delete() {
      getColMap(col).delete(id);
    },
  };
}

let autoIdCounter = 0;

function makeQuery(
  col: string,
  filters: Array<{ field: string; op: string; val: any }> = [],
  maxLimit?: number
): any {
  return {
    where(field: string, op: string, val: any) {
      return makeQuery(col, [...filters, { field, op, val }], maxLimit);
    },
    orderBy() {
      return this;
    },
    limit(n: number) {
      return makeQuery(col, filters, n);
    },
    doc(id?: string) {
      autoIdCounter += 1;
      const docId = id || `auto_${col}_${autoIdCounter}`;
      return makeDocRef(col, docId);
    },
    async add(data: any) {
      autoIdCounter += 1;
      const docId = `auto_${col}_${autoIdCounter}`;
      const ref = makeDocRef(col, docId);
      await ref.set(data);
      return ref;
    },
    async get() {
      const m = getColMap(col);
      let entries = Array.from(m.entries()).filter(([, val]) =>
        filters.every((f) => {
          const v = val?.[f.field];
          if (f.op === '==') return v === f.val;
          if (f.op === 'array-contains') return Array.isArray(v) && v.includes(f.val);
          if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(v);
          return true;
        })
      );
      if (typeof maxLimit === 'number') {
        entries = entries.slice(0, maxLimit);
      }
      return {
        empty: entries.length === 0,
        size: entries.length,
        docs: entries.map(([docId, val]) => ({
          id: docId,
          exists: true,
          data: () => structuredClone(val),
          ref: makeDocRef(col, docId),
        })),
      };
    },
  };
}

const mockGenerateContent = vi.fn();
const mockRecordAuditLog = vi.fn().mockResolvedValue(undefined);

let ctxMod: typeof import('../server/services/supportAiContextService');
let teamMod: typeof import('../server/services/supportTeamService');
let ticketMod: typeof import('../server/services/supportTicketService');
let aiMod: typeof import('../server/services/supportAiService');

const prevUseAdmin = process.env.USE_ADMIN_FIRESTORE;
const prevSvcJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const prevGeminiKey = process.env.GEMINI_API_KEY;

const superActor = {
  uid: 'super_1',
  email: 'super@sge.edu.mz',
  nome: 'Superadmin SGE',
  role: 'super_admin' as const,
  tenant_id: 'super-admin',
};

const allEnabledCaps: SupportAiCapabilities = {
  usar_codigo_sistema: true,
  acessar_logs_sistema: true,
  acessar_dados_solicitante: true,
  verificar_conta_usuario: true,
  consultar_permissoes_modulos: true,
  consultar_historico_solicitacoes: true,
  consultar_faturacao_instituicao: true,
  consultar_estrutura_academica: true,
};

function makeBaseConfig(caps: Partial<SupportAiCapabilities>) {
  const now = new Date().toISOString();
  return {
    id: 'ia_test_1',
    agent_id: 'ia_test_1',
    tenant_id: 'global',
    modelo: 'gemini-4-hydrogen' as const,
    modo_execucao: 'gemini_direct' as const,
    prompt_sistema: 'Ajude os utilizadores com rigor.',
    personalidade: 'Cortês',
    idioma_padrao: 'pt',
    limiar_confianca: 0.7,
    usar_apenas_faq_autorizada: true,
    max_turnos_ia: 4,
    auto_responder_tickets: true,
    palavras_chave_escalonamento: [],
    capacidades_acesso: normalizeAiCapabilities(caps),
    total_interacoes: 0,
    total_escalonamentos: 0,
    created_at: now,
    updated_at: now,
    updated_by: 'super@sge.edu.mz',
  };
}

describe('Checklist de Capacidades e Acessos do Agente IA', () => {
  beforeAll(async () => {
    vi.resetModules();
    process.env.USE_ADMIN_FIRESTORE = 'true';
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    vi.doMock('firebase-admin/app', () => ({
      getApps: () => [{ name: '[DEFAULT]' }],
      initializeApp: () => ({ name: '[DEFAULT]' }),
    }));
    vi.doMock('firebase-admin/auth', () => ({
      getAuth: () => ({
        verifyIdToken: vi.fn(),
        getUserByEmail: vi.fn(),
        createUser: vi.fn(),
        updateUser: vi.fn(),
        setCustomUserClaims: vi.fn(),
        revokeRefreshTokens: vi.fn(),
      }),
    }));
    vi.doMock('firebase-admin/firestore', () => ({
      getFirestore: () => ({
        collection: (col: string) => makeQuery(col),
        batch: () => {
          const ops: Array<() => Promise<void>> = [];
          return {
            set: (ref: any, data: any, opts?: any) => ops.push(() => ref.set(data, opts)),
            update: (ref: any, data: any) => ops.push(() => ref.update(data)),
            delete: (ref: any) => ops.push(() => ref.delete()),
            commit: async () => {
              for (const fn of ops) await fn();
            },
          };
        },
      }),
    }));
    vi.doMock('../server/security/audit', () => ({
      recordAuditLog: mockRecordAuditLog,
    }));
    vi.doMock('@google/genai', () => ({
      GoogleGenAI: class MockGoogleGenAI {
        models = { generateContent: mockGenerateContent };
      },
      Type: {
        OBJECT: 'OBJECT',
        STRING: 'STRING',
        NUMBER: 'NUMBER',
        BOOLEAN: 'BOOLEAN',
        ARRAY: 'ARRAY',
      },
      ThinkingLevel: { LOW: 'LOW' },
    }));

    ctxMod = await import('../server/services/supportAiContextService');
    teamMod = await import('../server/services/supportTeamService');
    ticketMod = await import('../server/services/supportTicketService');
    aiMod = await import('../server/services/supportAiService');
  });

  afterAll(() => {
    vi.doUnmock('firebase-admin/app');
    vi.doUnmock('firebase-admin/auth');
    vi.doUnmock('firebase-admin/firestore');
    vi.doUnmock('../server/security/audit');
    vi.doUnmock('@google/genai');
    vi.resetModules();

    if (prevUseAdmin === undefined) delete process.env.USE_ADMIN_FIRESTORE;
    else process.env.USE_ADMIN_FIRESTORE = prevUseAdmin;
    if (prevSvcJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSvcJson;
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
  });

  beforeEach(() => {
    store.clear();
    autoIdCounter = 0;
    mockGenerateContent.mockReset();
    mockRecordAuditLog.mockClear();
  });

  it('normaliza catálogo, padrões e valida schemas Zod estritos de capacidades', () => {
    expect(AI_CAPABILITIES_CATALOG).toHaveLength(8);
    expect(normalizeAiCapabilities(undefined)).toEqual(DEFAULT_AI_CAPABILITIES);
    expect(countEnabledCapabilities(DEFAULT_AI_CAPABILITIES)).toBe(5);
    expect(countEnabledCapabilities(allEnabledCaps)).toBe(8);
    expect(getEnabledCapabilityDefinitions({ usar_codigo_sistema: false, acessar_logs_sistema: true }).some((d) => d.key === 'acessar_logs_sistema')).toBe(true);

    const parsedCaps = SupportAiCapabilitiesSchema.parse({
      usar_codigo_sistema: true,
      acessar_logs_sistema: true,
    });
    expect(parsedCaps.acessar_dados_solicitante).toBe(true);
    expect(parsedCaps.acessar_logs_sistema).toBe(true);

    // Reject unknown keys strictly
    const badCaps = SupportAiCapabilitiesSchema.safeParse({
      usar_codigo_sistema: true,
      acessar_segredos_servidor: true,
    });
    expect(badCaps.success).toBe(false);

    const createValid = SupportAiAgentCreateSchema.safeParse({
      tenant_id: 'global',
      nome: 'Agente Técnico SGE',
      departamento_id: 'dept_1',
      prompt_sistema: 'Responder com base no código e na conta do solicitante.',
      capacidades_acesso: allEnabledCaps,
    });
    expect(createValid.success).toBe(true);

    const updatePartial = SupportAiAgentUpdateSchema.safeParse({
      capacidades_acesso: { acessar_logs_sistema: true },
    });
    expect(updatePartial.success).toBe(true);

    const sbValid = SupportAiSandboxTestSchema.safeParse({
      mensagem: 'Porque minha conta está bloqueada?',
      tenant_id: 'tenant_a',
      solicitante_email: 'docente@escola-a.mz',
    });
    expect(sbValid.success).toBe(true);

    const sbBadEmail = SupportAiSandboxTestSchema.safeParse({
      mensagem: 'Teste email inválido',
      solicitante_email: '',
    });
    expect(sbBadEmail.success).toBe(false);
  });

  it('bloqueia estritamente dados e verificação de conta do utilizador quando não há solicitação activa deste', async () => {
    getColMap('users').set('user_a1', {
      tenant_id: 'tenant_a',
      nome: 'Maria Nhantumbo',
      email: 'maria@escola-a.mz',
      tipo: 'professor',
      ativo: true,
      senha: 'HASHED_SECRET_PASSWORD',
      senha_temporaria: 'Temp@1234',
    });

    // Live request = false -> MUST skip all 4 requester-scoped capabilities even if enabled
    const resNoRequest = await ctxMod.collectAiAuthorizedContext({
      config: makeBaseConfig(allEnabledCaps),
      queryText: 'Como funciona o módulo de propinas?',
      subject: 'Dúvida geral',
      tenantId: 'tenant_a',
      requesterId: 'user_a1',
      requesterEmail: 'maria@escola-a.mz',
      isLiveTicketRequest: false,
    });

    expect(resNoRequest.usedCapabilities).toContain('usar_codigo_sistema');
    expect(resNoRequest.usedCapabilities).not.toContain('acessar_dados_solicitante');
    expect(resNoRequest.usedCapabilities).not.toContain('verificar_conta_usuario');
    expect(resNoRequest.usedCapabilities).not.toContain('consultar_permissoes_modulos');
    expect(resNoRequest.usedCapabilities).not.toContain('consultar_historico_solicitacoes');
    expect(resNoRequest.skippedCapabilities.map((s) => s.key)).toEqual([
      'acessar_dados_solicitante',
      'verificar_conta_usuario',
      'consultar_permissoes_modulos',
      'consultar_historico_solicitacoes',
    ]);
    const serialized = JSON.stringify(resNoRequest.contextBlocks);
    expect(serialized).not.toContain('Maria Nhantumbo');
    expect(serialized).not.toContain('HASHED_SECRET_PASSWORD');
    expect(serialized).not.toContain('Temp@1234');

    // Missing requester identity with isLiveTicketRequest=true -> also skipped
    const resNoIdentity = await ctxMod.collectAiAuthorizedContext({
      config: makeBaseConfig(allEnabledCaps),
      queryText: 'Consulta sem remetente',
      subject: 'Teste',
      tenantId: 'tenant_a',
      isLiveTicketRequest: true,
    });
    expect(resNoIdentity.usedCapabilities).not.toContain('acessar_dados_solicitante');
    expect(resNoIdentity.usedCapabilities).not.toContain('verificar_conta_usuario');
  });

  it('recolhe contexto autorizado completo (código, logs sanitizados, conta, permissões, histórico, faturação, escolas) com isolamento de tenant', async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    getColMap('tenants').set('tenant_a', {
      nome: 'Instituto Politécnico Esperança',
      status: 'ativo',
      tipoInstituicao: 'instituto',
      plano_nome: 'Plano Pro',
      data_vencimento: yesterday,
      stripe_customer_id: 'cus_secret_12345',
    });
    getColMap('escolas').set('esc_a1', {
      tenant_id: 'tenant_a',
      nome: 'Campus Central Maputo',
      ativo: true,
    });
    getColMap('escolas').set('esc_b1', {
      tenant_id: 'tenant_b',
      nome: 'Escola Confidencial Tenant B',
      ativo: true,
    });
    getColMap('configuracoes').set('cfg_a1', {
      tenant_id: 'tenant_a',
      ano_letivo_atual: '2026',
      moeda_padrao: 'MZN',
    });
    getColMap('users').set('user_a1', {
      tenant_id: 'tenant_a',
      nome: 'Carlos Sitoe',
      email: 'carlos@esperanca.mz',
      tipo: 'professor',
      escola_id: 'esc_a1',
      ativo: true,
      ultimo_login: '2026-11-30T10:00:00.000Z',
      senha: 'DO_NOT_LEAK_PASSWORD',
      senha_temporaria: 'DO_NOT_LEAK_TEMP',
      modulo_acessos: {
        notas: { habilitado: true, acoes: { visualizar: true, criar: true, editar: true, eliminar: false } },
        financeiro: { habilitado: false, acoes: { visualizar: false } },
      },
    });
    getColMap('logs_erros').set('err_a1', {
      tenant_id: 'tenant_a',
      modulo: 'Avaliações',
      severidade: 'alto',
      mensagem: 'Falha ao gravar nota com Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdef123456.sig12345 e chave sk-abc1234567890123456',
      created_at: '2026-12-01T01:00:00.000Z',
    });
    getColMap('logs_erros').set('err_b1', {
      tenant_id: 'tenant_b',
      modulo: 'Outro Tenant',
      severidade: 'alto',
      mensagem: 'Erro secreto do Tenant B',
      created_at: '2026-12-01T01:00:00.000Z',
    });
    getColMap('pagamentos').set('pay_a1', {
      tenant_id: 'tenant_a',
      valor: 4500,
      status: 'atrasado',
      data_vencimento: yesterday,
      metodo: 'MPesa',
    });
    getColMap('pagamentos').set('pay_b1', {
      tenant_id: 'tenant_b',
      valor: 99999,
      status: 'pago',
      data_vencimento: yesterday,
      metodo: 'Stripe',
    });
    getColMap('support_tickets').set('t_prev_1', {
      codigo: 'SUP-0100',
      tenant_id: 'tenant_a',
      solicitante_id: 'user_a1',
      assunto: 'Dificuldade ao submeter notas do 2o trimestre',
      categoria: 'Académico',
      estado: 'resolvido',
      updated_at: '2026-11-20T09:00:00.000Z',
    });
    getColMap('support_tickets').set('t_curr', {
      codigo: 'SUP-0105',
      tenant_id: 'tenant_a',
      solicitante_id: 'user_a1',
      assunto: 'Não consigo gravar notas',
      categoria: 'Suporte Técnico',
      estado: 'aberto',
      updated_at: '2026-12-01T01:30:00.000Z',
    });

    const result = await ctxMod.collectAiAuthorizedContext({
      config: makeBaseConfig(allEnabledCaps),
      queryText: 'Não consigo gravar notas nem abrir módulo de subscrição expirada',
      subject: 'Erro ao gravar notas',
      tenantId: 'tenant_a',
      requesterId: 'user_a1',
      requesterEmail: 'carlos@esperanca.mz',
      requesterRole: 'professor',
      currentTicketId: 't_curr',
      isLiveTicketRequest: true,
    });

    expect(result.usedCapabilities).toHaveLength(8);
    expect(result.skippedCapabilities).toHaveLength(0);

    const joined = result.contextBlocks.map((b) => `${b.title}\n${b.content}`).join('\n\n');
    expect(joined).toContain('MÓDULOS OFICIAIS DO SGE');
    expect(joined).toContain('Carlos Sitoe');
    expect(joined).toContain('Campus Central Maputo');
    expect(joined).toContain('EXPIRADA');
    expect(joined).toContain('notas [visualizar,criar,editar]');
    expect(joined).toContain('SUP-0100');
    expect(joined).not.toContain('SUP-0105'); // excludes current ticket from history
    expect(joined).toContain('1 em atraso');
    expect(joined).toContain('2026');

    // Security & tenant isolation assertions
    expect(joined).not.toContain('DO_NOT_LEAK_PASSWORD');
    expect(joined).not.toContain('DO_NOT_LEAK_TEMP');
    expect(joined).not.toContain('cus_secret_12345');
    expect(joined).not.toContain('sk-abc1234567890123456');
    expect(joined).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(joined).not.toContain('Erro secreto do Tenant B');
    expect(joined).not.toContain('Escola Confidencial Tenant B');
    expect(joined).not.toContain('99999');
  });

  it('persiste capacidades_acesso no CRUD do agente IA e injecta contexto autorizado no atendimento de ticket e sandbox', async () => {
    const { department } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Suporte Técnico', padrao: true },
      superActor
    );

    const { item } = await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Agente Diagnóstico SGE',
        departamento_id: department.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Diagnosticar conta e funcionalidades usando apenas os acessos autorizados.',
        personalidade: 'Analítico',
        idioma_padrao: 'pt',
        limiar_confianca: 0.7,
        usar_apenas_faq_autorizada: true,
        max_turnos_ia: 4,
        auto_responder_tickets: false,
        palavras_chave_escalonamento: [],
        capacidades_acesso: allEnabledCaps,
      },
      superActor
    );

    expect(item.config.capacidades_acesso).toEqual(allEnabledCaps);

    const updated = await aiMod.updateSupportAiAgent(
      item.agent.id,
      { capacidades_acesso: { acessar_logs_sistema: false } },
      superActor
    );
    expect(updated?.config.capacidades_acesso?.acessar_logs_sistema).toBe(false);
    expect(updated?.config.capacidades_acesso?.usar_codigo_sistema).toBe(true);

    // Seed requester account + expired tenant (NO FAQ articles!)
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    getColMap('tenants').set('tenant_a', {
      nome: 'Colégio Horizonte',
      status: 'ativo',
      tipoInstituicao: 'escola',
      plano_nome: 'Plano Escola',
      data_vencimento: yesterday,
    });
    getColMap('users').set('stu_a1', {
      tenant_id: 'tenant_a',
      nome: 'Ana Chissano',
      email: 'ana@horizonte.mz',
      tipo: 'admin',
      ativo: true,
    });

    // 1. Sandbox WITHOUT solicitante_email -> requester checks skipped
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Verifique os módulos e regras da plataforma.',
        confianca: 0.9,
        escalonar_humano: false,
      }),
    });
    const sbWithoutRequester = await aiMod.testSupportAiSandbox(item.agent.id, {
      assunto: 'Como funciona a renovação?',
      mensagem: 'Explique as regras de subscrição expirada.',
      tenant_id: 'tenant_a',
      role: 'admin',
    });
    expect(sbWithoutRequester?.contexto_usado).toContain('Código do Sistema');
    expect(sbWithoutRequester?.contexto_usado).not.toContain('Estado da Conta');
    expect(sbWithoutRequester?.contexto_usado).not.toContain('Dados do Solicitante');

    // 2. Sandbox WITH solicitante_email -> requester checks enabled
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'A sua subscrição encontra-se expirada, pelo que a gravação está bloqueada.',
        confianca: 0.92,
        escalonar_humano: false,
      }),
    });
    const sbWithRequester = await aiMod.testSupportAiSandbox(item.agent.id, {
      assunto: 'Botão de guardar desactivado',
      mensagem: 'Porque não consigo guardar alterações?',
      tenant_id: 'tenant_a',
      role: 'admin',
      solicitante_email: 'ana@horizonte.mz',
    });
    expect(sbWithRequester?.contexto_usado).toContain('Dados do Solicitante');
    expect(sbWithRequester?.contexto_usado).toContain('Estado da Conta');

    // 3. Live Ticket execution without FAQ articles succeeds using authorized context
    const { ticket } = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Erro de gravação na conta',
        categoria: 'Suporte Técnico',
        departamento_id: department.id,
        mensagem: 'Não consigo gravar nenhum dado hoje.',
        canal: 'portal',
      },
      {
        uid: 'stu_a1',
        email: 'ana@horizonte.mz',
        nome: 'Ana Chissano',
        role: 'admin',
        tenant_id: 'tenant_a',
      }
    );

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Verificámos a sua conta do Colégio Horizonte: a subscrição expirou ontem e precisa de renovação para restaurar a gravação.',
        confianca: 0.94,
        escalonar_humano: false,
      }),
    });

    const liveExec = await aiMod.runSupportAiForTicket({
      ticketId: ticket.id,
      agentId: item.agent.id,
      actor: superActor,
    });

    expect(liveExec?.escalonado).toBe(false);
    expect(liveExec?.message.conteudo).toContain('subscrição expirou');
    const lastPromptArg = mockGenerateContent.mock.calls.at(-1)?.[0]?.contents || '';
    expect(String(lastPromptArg)).toContain('Ana Chissano');
    expect(String(lastPromptArg)).toContain('EXPIRADA');
  });
});
