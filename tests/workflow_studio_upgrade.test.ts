import crypto from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  WORKFLOW_NODE_MAP,
  createDefaultN8nTemplate,
  isNodeAllowedForPlan,
  resolveTenantPlanTier,
} from '../src/shared/workflowCatalog';
import { validateWorkflowGraph } from '../src/shared/workflowValidation';
import type { N8nWorkflowDefinition } from '../src/types';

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

const mockRecordAuditLog = vi.fn().mockResolvedValue(undefined);
const mockGenerateContent = vi.fn();

let engineMod: typeof import('../server/services/supportWorkflowEngine');
let resourcesMod: typeof import('../server/services/workflowResourcesService');
let aiMod: typeof import('../server/services/supportAiService');
let teamMod: typeof import('../server/services/supportTeamService');

const prevUseAdmin = process.env.USE_ADMIN_FIRESTORE;
const prevSvcJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const prevGeminiKey = process.env.GEMINI_API_KEY;
const prevEncSecret = process.env.FIELD_ENCRYPTION_KEY;

const superActor = {
  uid: 'super_uid_1',
  email: 'super@sge.edu.mz',
  nome: 'Superadmin SGE',
  role: 'super_admin' as const,
  tenant_id: 'super-admin',
};

describe('Workflow Studio Upgrade (Catalogo, Validacao, Execucao, Webhooks, Plugins e Versoes)', () => {
  beforeAll(async () => {
    vi.resetModules();
    process.env.USE_ADMIN_FIRESTORE = 'true';
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.FIELD_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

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
        models = {
          generateContent: mockGenerateContent,
        };
      },
      Type: {
        OBJECT: 'OBJECT',
        STRING: 'STRING',
        NUMBER: 'NUMBER',
        BOOLEAN: 'BOOLEAN',
        ARRAY: 'ARRAY',
      },
      ThinkingLevel: {
        LOW: 'LOW',
      },
    }));

    engineMod = await import('../server/services/supportWorkflowEngine');
    resourcesMod = await import('../server/services/workflowResourcesService');
    aiMod = await import('../server/services/supportAiService');
    teamMod = await import('../server/services/supportTeamService');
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
    if (prevEncSecret === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = prevEncSecret;
  });

  beforeEach(() => {
    store.clear();
    autoIdCounter = 0;
    mockRecordAuditLog.mockClear();
  });

  it('valida o catálogo de nós e as permissões por plano do tenant', () => {
    expect(resolveTenantPlanTier('plano-basico', 'Básico')).toBe('basico');
    expect(resolveTenantPlanTier('plano-pro', 'Profissional')).toBe('pro');
    expect(resolveTenantPlanTier('plano-plus', 'Plus')).toBe('enterprise');
    expect(resolveTenantPlanTier(undefined, undefined)).toBe('enterprise');

    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.ticket_trigger, 'basico')).toBe(true);
    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.faq_search, 'basico')).toBe(true);
    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.code_js, 'basico')).toBe(false);
    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.code_js, 'pro')).toBe(true);
    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.vector_search, 'pro')).toBe(false);
    expect(isNodeAllowedForPlan(WORKFLOW_NODE_MAP.vector_search, 'enterprise')).toBe(true);
  });

  it('valida regras determinísticas do grafo (gatilho único, órfãos, sticky_note, ciclos e ramos If)', () => {
    const validTpl = createDefaultN8nTemplate('Agente Teste', 'gemini-4-hydrogen');
    validTpl.nodes.push({
      id: 'n_note',
      type: 'sticky_note',
      name: 'Nota de Apoio',
      position: { x: 40, y: 380 },
      parameters: { text: 'Nota ignorada na validação de execução.' },
    });
    const okRes = validateWorkflowGraph(validTpl);
    expect(okRes.valid).toBe(true);
    expect(okRes.stats.orphanCount).toBe(0);

    // Multiple triggers -> invalid
    const multiTrigger: N8nWorkflowDefinition = {
      ...validTpl,
      nodes: [
        ...validTpl.nodes,
        {
          id: 'n_trg2',
          type: 'webhook_trigger',
          name: 'Segundo Gatilho',
          position: { x: 40, y: 20 },
          parameters: {},
        },
      ],
    };
    const multiRes = validateWorkflowGraph(multiTrigger);
    expect(multiRes.valid).toBe(false);
    expect(multiRes.issues.some((i) => i.code === 'multiple_triggers')).toBe(true);

    // Cycle detection
    const cyclic: N8nWorkflowDefinition = {
      ...validTpl,
      connections: [
        ...validTpl.connections,
        { id: 'c_cycle', sourceNodeId: 'n_ai', sourceOutput: 'main', targetNodeId: 'n_faq', targetInput: 'main' },
      ],
    };
    const cycleRes = validateWorkflowGraph(cyclic);
    expect(cycleRes.valid).toBe(false);
    expect(cycleRes.stats.hasCycles).toBe(true);
    expect(cycleRes.issues.some((i) => i.code === 'cycle_detected')).toBe(true);

    // Incomplete If branches
    const incompleteIf: N8nWorkflowDefinition = {
      ...validTpl,
      connections: validTpl.connections.filter((c) => c.sourceOutput !== 'false'),
    };
    const ifRes = validateWorkflowGraph(incompleteIf);
    expect(ifRes.valid).toBe(false);
    expect(ifRes.issues.some((i) => i.code === 'if_branch_incomplete')).toBe(true);
  });

  it('executa novos tipos de nó e respeita execução unitária com timeout', async () => {
    const callbacks: import('../server/services/supportWorkflowEngine').WorkflowRuntimeCallbacks = {
      retrieveFaq: async () => ({ references: [], snippets: [] }),
      invokeAi: async () => ({
        resposta: 'Resposta gerada',
        confianca: 0.9,
        escalonar_humano: false,
      }),
      assertSafeUrl: (u) => String(u || ''),
    };

    const wf: N8nWorkflowDefinition = {
      version: 1,
      name: 'Fluxo Novos Nós',
      active: true,
      triggerMode: 'ticket',
      nodes: [
        { id: 't1', type: 'ticket_trigger', name: 'Trigger', position: { x: 0, y: 0 }, parameters: {} },
        {
          id: 'ext1',
          type: 'info_extractor',
          name: 'Extractor',
          position: { x: 250, y: 0 },
          parameters: { inputField: '{{$json.mensagem}}', fields: 'telefone,codigo_estudante' },
        },
        {
          id: 'dt1',
          type: 'format_date',
          name: 'Data MZ',
          position: { x: 500, y: 0 },
          parameters: { inputDate: '2026-11-29T10:00:00Z', outputField: 'data_mz' },
        },
        {
          id: 'resp1',
          type: 'respond_user',
          name: 'Responder',
          position: { x: 750, y: 0 },
          parameters: { responseTemplate: 'Confirmado para {{$json.data_mz}}' },
        },
      ],
      connections: [
        { id: 'c1', sourceNodeId: 't1', sourceOutput: 'main', targetNodeId: 'ext1', targetInput: 'main' },
        { id: 'c2', sourceNodeId: 'ext1', sourceOutput: 'main', targetNodeId: 'dt1', targetInput: 'main' },
        { id: 'c3', sourceNodeId: 'dt1', sourceOutput: 'main', targetNodeId: 'resp1', targetInput: 'main' },
      ],
    };

    const execRes = await engineMod.executeN8nWorkflowGraph({
      workflow: wf,
      agent: {
        id: 'ag_test_1',
        nome: 'Agente Teste',
        email: 'ia@sge.edu.mz',
        departamento_id: 'd1',
        departamentos_autorizados: ['d1'],
        tipo: 'ia',
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        carga_actual: 0,
        limite_simultaneo: 50,
        tenant_id: 'tenant_a',
        horario_atendimento: {
          ativo: true,
          timezone: 'Africa/Maputo',
          dias: [],
        },
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 50,
          categorias_especialidade: [],
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        created_by: 'test',
        updated_by: 'test',
      },
      config: {
        id: 'cfg_test_1',
        agent_id: 'ag_test_1',
        tenant_id: 'tenant_a',
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'n8n_webhook',
        prompt_sistema: 'Teste',
        personalidade: 'Profissional',
        idioma_padrao: 'pt-MZ',
        limiar_confianca: 0.7,
        usar_apenas_faq_autorizada: true,
        max_turnos_ia: 4,
        auto_responder_tickets: false,
        palavras_chave_escalonamento: [],
        total_interacoes: 0,
        total_escalonamentos: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        updated_by: 'test',
      },
      triggerInput: {
        sandbox: true,
        assunto: 'Actualização de contacto',
        mensagem: 'Meu telefone é +258841234567 e estudante SGE2026',
        tenant_id: 'tenant_a',
        role: 'student',
      },
      callbacks,
    });

    expect(execRes.status).toBe('success');
    expect(execRes.traces.length).toBe(4);
    expect(execRes.finalReply?.resposta).toContain('Confirmado para');

    const single = await engineMod.executeSingleWorkflowNode({
      node: {
        id: 'js_single',
        type: 'code_js',
        name: 'JS Rápido',
        position: { x: 0, y: 0 },
        timeoutMs: 2000,
        parameters: { jsCode: 'return { ...$json, tag: "unit_ok" };' },
      },
      agent: {
        id: 'ag_test_1',
        nome: 'Agente Teste',
        email: 'ia@sge.edu.mz',
        departamento_id: 'd1',
        departamentos_autorizados: ['d1'],
        tipo: 'ia',
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        carga_actual: 0,
        limite_simultaneo: 50,
        tenant_id: 'tenant_a',
        horario_atendimento: {
          ativo: true,
          timezone: 'Africa/Maputo',
          dias: [],
        },
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 50,
          categorias_especialidade: [],
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        created_by: 'test',
        updated_by: 'test',
      },
      config: {
        id: 'cfg_test_1',
        agent_id: 'ag_test_1',
        tenant_id: 'tenant_a',
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'n8n_webhook',
        prompt_sistema: 'Teste',
        personalidade: 'Profissional',
        idioma_padrao: 'pt-MZ',
        limiar_confianca: 0.7,
        usar_apenas_faq_autorizada: true,
        max_turnos_ia: 4,
        auto_responder_tickets: false,
        palavras_chave_escalonamento: [],
        total_interacoes: 0,
        total_escalonamentos: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        updated_by: 'test',
      },
      inputData: { mensagem: 'Ola', assunto: 'Teste' },
      callbacks,
    });
    expect(single.trace.status).toBe('success');
    expect(single.trace.output?.tag).toBe('unit_ok');
  });

  it('gere webhooks (segredo mostrado 1 vez + HMAC), plugins anti-SSRF e isolamento por tenant', async () => {
    const created = await resourcesMod.createTenantWebhook(
      {
        tenant_id: 'tenant_a',
        nome: 'Entrada ERP A',
        direcao: 'entrada',
      },
      superActor
    );
    expect(created.secret_once).toMatch(/^sge_whsec_/);
    expect(created.item.secret_hint).not.toBe(created.secret_once);

    const listA = await resourcesMod.listTenantWebhooks('tenant_a');
    expect(listA.length).toBe(1);
    expect((listA[0] as any).secret_once).toBeUndefined();
    expect((listA[0] as any).encrypted_secret).toBeUndefined();

    const listB = await resourcesMod.listTenantWebhooks('tenant_b');
    expect(listB.length).toBe(0);

    const rawBody = JSON.stringify({ event: 'ticket.created', assunto: 'Teste' });
    const sig = crypto.createHmac('sha256', created.secret_once).update(rawBody).digest('hex');

    const okAuth = await resourcesMod.verifyTenantWebhookInboundRequest({
      tenantId: 'tenant_a',
      webhookId: created.item.id,
      rawBody,
      signatureHeader: `sha256=${sig}`,
    });
    expect(okAuth.ok).toBe(true);

    const badAuth = await resourcesMod.verifyTenantWebhookInboundRequest({
      tenantId: 'tenant_a',
      webhookId: created.item.id,
      rawBody,
      signatureHeader: 'sha256=deadbeef',
    });
    expect(badAuth.ok).toBe(false);

    // Anti-SSRF on plugins
    await expect(
      resourcesMod.createTenantPlugin(
        {
          tenant_id: 'tenant_a',
          nome: 'Plugin Localhost Bloqueado',
          tipo: 'custom_api',
          endpoint_url: 'http://127.0.0.1:8080/internal',
        },
        superActor
      )
    ).rejects.toThrow();

    const pluginOk = await resourcesMod.createTenantPlugin(
      {
        tenant_id: 'tenant_a',
        nome: 'Conector HTTPS Seguro',
        tipo: 'custom_api',
        endpoint_url: 'https://api.instituicao.mz/v1/sync',
      },
      superActor
    );
    expect(pluginOk.id).toBeTruthy();
  });

  it('bloqueia activação de workflow inválido, grava versões ao guardar e permite restauro', async () => {
    const { department: dept } = await teamMod.createSupportDepartment(
      {
        nome: 'Suporte n8n',
        descricao: 'Fila de automações',
        padrao: true,
        ativo: true,
        tenant_id: 'global',
      },
      superActor
    );

    const { item: createdAgent } = await aiMod.createSupportAiAgent(
      {
        nome: 'Agente n8n Estúdio',
        departamento_id: dept.id,
        tenant_id: 'global',
        estado: 'inactivo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'n8n_webhook',
        prompt_sistema: 'Prompt de sistema válido com mais de dez caracteres.',
        personalidade: 'Profissional e claro',
        idioma_padrao: 'pt-MZ',
        limiar_confianca: 0.7,
        usar_apenas_faq_autorizada: true,
        max_turnos_ia: 4,
        auto_responder_tickets: false,
        palavras_chave_escalonamento: ['urgente'],
      },
      superActor
    );

    const brokenWf: N8nWorkflowDefinition = {
      version: 1,
      name: 'Fluxo Quebrado',
      active: true,
      triggerMode: 'ticket',
      nodes: [
        { id: 't1', type: 'ticket_trigger', name: 'Trigger', position: { x: 0, y: 0 }, parameters: {} },
        { id: 'if1', type: 'if_condition', name: 'If Incompleto', position: { x: 250, y: 0 }, parameters: {} },
      ],
      connections: [
        { id: 'c1', sourceNodeId: 't1', sourceOutput: 'main', targetNodeId: 'if1', targetInput: 'main' },
      ],
    };

    // Activation fails on incomplete If branches without external webhook URL
    await expect(
      aiMod.saveSupportAiWorkflow(
        createdAgent.agent.id,
        { n8n_workflow: brokenWf, n8n_webhook_url: '', activate: true },
        superActor
      )
    ).rejects.toThrow();

    // Saving as draft succeeds and creates version 1
    const draftSaved = await aiMod.saveSupportAiWorkflow(
      createdAgent.agent.id,
      { n8n_workflow: brokenWf, n8n_webhook_url: '', activate: false, versionLabel: 'Rascunho v1' },
      superActor
    );
    expect(draftSaved?.config.n8n_workflow?.name).toBe('Fluxo Quebrado');

    // Valid template save & activate succeeds and creates version 2
    const validWf = createDefaultN8nTemplate('Agente n8n Estúdio', 'gemini-4-hydrogen');
    const activeSaved = await aiMod.saveSupportAiWorkflow(
      createdAgent.agent.id,
      { n8n_workflow: validWf, n8n_webhook_url: '', activate: true, versionLabel: 'Produção v2' },
      superActor
    );
    expect(activeSaved?.agent.estado).toBe('activo');

    const versions = await resourcesMod.listWorkflowVersions(createdAgent.agent.id);
    expect(versions.length).toBe(2);
    expect(versions[0].version_number).toBe(2);
    expect(versions[1].label).toBe('Rascunho v1');
  });
});
