import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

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

let teamMod: typeof import('../server/services/supportTeamService');
let ticketMod: typeof import('../server/services/supportTicketService');
let aiMod: typeof import('../server/services/supportAiService');
let faqMod: typeof import('../server/services/faqService');

const prevUseAdmin = process.env.USE_ADMIN_FIRESTORE;
const prevSvcJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const prevGeminiKey = process.env.GEMINI_API_KEY;

const superActor = {
  uid: 'super_uid_1',
  email: 'super@sge.edu.mz',
  nome: 'Superadmin SGE',
  role: 'super_admin' as const,
  tenant_id: 'super-admin',
};

const requesterDirector = {
  uid: 'dir_tenant_a',
  email: 'nelton@escola.mz',
  nome: 'Director Nelton',
  role: 'director' as const,
  tenant_id: 'tenant_a',
};

describe('Triagem Imediata por IA, Encaminhamento por Área e Notificação ao Solicitante', () => {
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

    teamMod = await import('../server/services/supportTeamService');
    ticketMod = await import('../server/services/supportTicketService');
    aiMod = await import('../server/services/supportAiService');
    faqMod = await import('../server/services/faqService');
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
    process.env.GEMINI_API_KEY = 'test-gemini-key';
  });

  it('assume e responde imediatamente sem regras explícitas quando a IA tem confiança, notificando o solicitante', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { category } = await faqMod.createFaqCategory({ tenant_id: 'global', nome: 'Biblioteca' }, superActor);
    await faqMod.createFaqArticle(
      {
        tenant_id: 'global',
        tipo: 'faq',
        titulo: 'Acesso à Biblioteca Digital',
        resposta_html: '<p>Aceda através do menu Biblioteca Digital no portal da escola.</p>',
        categoria_id: category.id,
        palavras_chave: ['biblioteca', 'digital'],
        estado: 'publicado',
        prioridade: 90,
        visibilidade: 'todos',
        utilizavel_ia: true,
        anexos: [],
      },
      superActor
    );

    const { item: ia } = await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Uchiha IA',
        departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Responda ou encaminhe para a área certa.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 4,
        usar_apenas_faq_autorizada: true,
        limiar_confianca: 0.7,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Para abrir a Biblioteca Digital, seleccione o módulo Biblioteca Digital no menu lateral do portal.',
        confianca: 0.91,
        escalonar_humano: false,
        artigos_referenciados: ['Acesso à Biblioteca Digital'],
      }),
    });

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Biblioteca Digital',
        categoria: 'Biblioteca Digital e Acervo',
        departamento_id: geral.id,
        mensagem: 'Como aceder aos livros digitais?',
        canal: 'portal',
      },
      requesterDirector
    );

    expect(created.ticket.responsavel_id).toBe(ia.agent.id);
    expect(created.ticket.responsavel_tipo).toBe('ia');
    expect(created.ticket.estado).toBe('em_atendimento');
    expect(created.ticket.primeira_resposta_em).not.toBeNull();

    const notifs = Array.from(getColMap('notificacoes').values());
    const userNotif = notifs.find(
      (n) => n.destinatario_id === requesterDirector.uid && n.ticket_id === created.ticket.id
    );
    expect(userNotif).toBeDefined();
    expect(userNotif?.destinatario_email).toBe(requesterDirector.email);
  });

  it('encaminha de imediato para a área Financeira + especialista da área e notifica solicitante e responsável mesmo sem regras criadas', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { department: financas } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Finanças', padrao: false },
      superActor
    );
    const { department: ti } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'TI', padrao: false },
      superActor
    );

    const { agent: finHuman } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Ana Finanças',
        email: 'ana.fin@sge.edu.mz',
        departamento_id: financas.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 80,
          categorias_especialidade: ['Propinas', 'Facturação', 'Pagamentos'],
        },
      },
      superActor
    );

    await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Bruno TI',
        email: 'bruno.ti@sge.edu.mz',
        departamento_id: ti.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 80,
          categorias_especialidade: ['Suporte Técnico'],
        },
      },
      superActor
    );

    // IA está associada apenas a Geral (cenário real de produção) e encaminha ao detectar necessidade humana
    await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Uchiha Triagem',
        departamento_id: geral.id,
        fallback_departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Analise e encaminhe para a área correcta.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 4,
        usar_apenas_faq_autorizada: true,
        limiar_confianca: 0.75,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Vou encaminhar este estorno de propina para a equipa Financeira.',
        confianca: 0.52,
        escalonar_humano: true,
        motivo_escalonamento: 'Reembolso exige verificação financeira humana.',
        departamento_sugerido: 'Finanças',
      }),
    });

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Duplicação de pagamento de propina',
        categoria: 'Pagamentos e Propinas',
        departamento_id: geral.id,
        mensagem: 'Paguei a factura duas vezes e preciso de reembolso.',
        canal: 'portal',
      },
      requesterDirector
    );

    expect(created.ticket.departamento_id).toBe(financas.id);
    expect(created.ticket.departamento_nome).toBe('Finanças');
    expect(created.ticket.responsavel_id).toBe(finHuman.id);
    expect(created.ticket.responsavel_nome).toBe('Ana Finanças');
    expect(created.ticket.responsavel_tipo).toBe('humano');
    expect(created.ticket.estado).toBe('em_atendimento');

    const notifs = Array.from(getColMap('notificacoes').values());
    const requesterNotif = notifs.find(
      (n) =>
        n.destinatario_id === requesterDirector.uid &&
        n.ticket_id === created.ticket.id &&
        n.mensagem.includes('Finanças') &&
        n.mensagem.includes('Ana Finanças')
    );
    expect(requesterNotif).toBeDefined();

    const assigneeNotif = notifs.find(
      (n) => Boolean(finHuman.uid) && n.destinatario_id === finHuman.uid && n.ticket_id === created.ticket.id
    );
    expect(assigneeNotif).toBeDefined();
  });

  it('se o provedor de IA falhar na abertura, não deixa solicitação parada e atribui de imediato à área e responsável + notifica utilizador', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { department: ti } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'TI', padrao: false },
      superActor
    );

    const { agent: tiHuman } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Carlos Sistemas',
        email: 'carlos.ti@sge.edu.mz',
        departamento_id: ti.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 90,
          categorias_especialidade: ['Suporte Técnico', 'Servidor', 'Erro'],
        },
      },
      superActor
    );

    await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'IA Principal',
        departamento_id: geral.id,
        fallback_departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Triagem automática.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 3,
        usar_apenas_faq_autorizada: true,
        limiar_confianca: 0.7,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    // Simular erro do provedor externo (sem chave válida)
    delete process.env.GEMINI_API_KEY;

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Erro 500 no acesso ao sistema',
        categoria: 'Suporte Técnico',
        departamento_id: geral.id,
        mensagem: 'O login apresenta erro de servidor técnico.',
        canal: 'portal',
      },
      requesterDirector
    );

    expect(created.ticket.departamento_id).toBe(ti.id);
    expect(created.ticket.responsavel_id).toBe(tiHuman.id);
    expect(created.ticket.responsavel_tipo).toBe('humano');
    expect(created.ticket.estado).toBe('em_atendimento');

    const notifs = Array.from(getColMap('notificacoes').values());
    const reqNotif = notifs.find(
      (n) =>
        n.destinatario_id === requesterDirector.uid &&
        n.ticket_id === created.ticket.id &&
        n.mensagem.includes('Carlos Sistemas')
    );
    expect(reqNotif).toBeDefined();
  });

  it('ao atingir limite de turnos numa nova mensagem do utilizador, escalona imediatamente para humano e notifica solicitante', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { agent: humanStaff } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Madara Uchiha',
        email: 'madara@sge.edu.mz',
        departamento_id: geral.id,
        funcao: 'supervisor',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: false,
          prioridade_atribuicao: 80,
          categorias_especialidade: [],
        },
      },
      superActor
    );
    await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Assistente IA',
        departamento_id: geral.id,
        fallback_departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Triagem.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 1,
        usar_apenas_faq_autorizada: true,
        limiar_confianca: 0.7,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Primeira orientação automática.',
        confianca: 0.9,
        escalonar_humano: false,
      }),
    });

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Dúvida sobre certificado',
        categoria: 'Geral',
        departamento_id: geral.id,
        mensagem: 'Como funciona o pedido?',
        canal: 'portal',
      },
      requesterDirector
    );
    expect(created.ticket.responsavel_tipo).toBe('ia');

    // Nova mensagem do utilizador atinge max_turnos_ia=1 -> escala imediatamente para Madara Uchiha
    const followUp = await ticketMod.addSupportTicketMessage({
      ticketId: created.ticket.id,
      conteudo: 'Ainda não consegui resolver com essa orientação.',
      caller: requesterDirector,
    });

    expect(followUp?.ticket.responsavel_id).toBe(humanStaff.id);
    expect(followUp?.ticket.responsavel_tipo).toBe('humano');
    expect(followUp?.ticket.estado).toBe('em_atendimento');

    const notifs = Array.from(getColMap('notificacoes').values());
    const forwardedNotif = notifs.find(
      (n) =>
        n.destinatario_id === requesterDirector.uid &&
        n.ticket_id === created.ticket.id &&
        n.mensagem.includes('Madara Uchiha')
    );
    expect(forwardedNotif).toBeDefined();
  });

  it('prioriza atendimento imediato da IA e fallback humano mesmo quando já existe uma regra menor_carga com horário restrito', async () => {
    const distMod = await import('../server/services/supportDistributionService');
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { department: adminDept } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Administração', padrao: false },
      superActor
    );

    const { agent: humanStaff } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Madara Uchiha',
        email: 'madara.hor@sge.edu.mz',
        departamento_id: geral.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 5,
        regras_atribuicao: {
          auto_atribuir: true,
          apenas_horario: true,
          prioridade_atribuicao: 50,
          categorias_especialidade: [],
        },
        horario_atendimento: {
          ativo: true,
          timezone: 'Africa/Maputo',
          dias: [{ dia: 'seg', ativo: true, inicio: '08:00', fim: '08:01' }],
        },
      },
      superActor
    );

    await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Uchiha',
        departamento_id: geral.id,
        fallback_departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 100,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Responda ou encaminhe.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 3,
        usar_apenas_faq_autorizada: true,
        limiar_confianca: 0.75,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    await distMod.createDistributionRule(
      {
        tenant_id: 'global',
        nome: 'Atribuição de Solicitações',
        ordem: 10,
        metodo: 'menor_carga',
        destino_departamento_id: geral.id,
        respeitar_horario_atendimento: true,
        exigir_disponibilidade_online: true,
        permitir_ocupado_se_sem_online: true,
        auto_executar_ia: true,
        escalonar_para_humano_se_ia_falhar: true,
      },
      superActor
    );

    // Simular IA a decidir encaminhar para Administração
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: 'Este pedido administrativo requer atenção directa de um responsável.',
        confianca: 0.5,
        escalonar_humano: true,
        motivo_escalonamento: 'Requer validação administrativa.',
        departamento_sugerido: 'Administração',
      }),
    });

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Solicitação de licença anual da escola',
        categoria: 'Administração',
        departamento_id: geral.id,
        mensagem: 'Preciso aprovar a configuração administrativa da escola.',
        canal: 'portal',
      },
      requesterDirector
    );

    expect(created.ticket.departamento_id).toBe(adminDept.id);
    expect(created.ticket.responsavel_id).toBe(humanStaff.id);
    expect(created.ticket.responsavel_tipo).toBe('humano');
    expect(created.ticket.estado).toBe('em_atendimento');

    const notifs = Array.from(getColMap('notificacoes').values());
    const reqNotif = notifs.find(
      (n) =>
        n.destinatario_id === requesterDirector.uid &&
        n.ticket_id === created.ticket.id &&
        n.mensagem.includes('Administração') &&
        n.mensagem.includes('Madara Uchiha')
    );
    expect(reqNotif).toBeDefined();
  });

  it('resolve nome de utilizador em vez do e-mail na criação e hidrata solicitações antigas com e-mail', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );

    await makeDocRef('users', 'usr_sem_nome_no_token').set({
      id: 'usr_sem_nome_no_token',
      uid: 'usr_sem_nome_no_token',
      email: 'escola.teste@sge.edu.mz',
      nome: 'Administrador de Escola Teste',
      tipo: 'director',
      tenant_id: 'tenant_a',
      ativo: true,
    });

    const callerOnlyEmail = {
      uid: 'usr_sem_nome_no_token',
      email: 'escola.teste@sge.edu.mz',
      role: 'director' as const,
      tenant_id: 'tenant_a',
    };

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Dúvida na emissão de recibo',
        categoria: 'Geral',
        departamento_id: geral.id,
        mensagem: 'Preciso confirmar a numeração dos recibos.',
        canal: 'portal',
      },
      callerOnlyEmail
    );

    expect(created.ticket.solicitante_nome).toBe('Administrador de Escola Teste');

    // Simular ticket legado salvo com e-mail como solicitante_nome
    await makeDocRef('support_tickets', 'legacy_ticket_email').set({
      id: 'legacy_ticket_email',
      codigo: 'TK-LEGACY-001',
      tenant_id: 'tenant_a',
      solicitante_id: 'usr_sem_nome_no_token',
      solicitante_nome: 'escola.teste@sge.edu.mz',
      solicitante_email: 'escola.teste@sge.edu.mz',
      solicitante_role: 'director',
      assunto: 'Pedido antigo',
      categoria: 'Geral',
      departamento_id: geral.id,
      departamento_nome: 'Geral',
      prioridade: 'normal',
      estado: 'aberto',
      canal: 'portal',
      total_mensagens: 1,
      ultima_mensagem_por: 'utilizador',
      data_abertura: new Date().toISOString(),
      ultima_interacao: new Date().toISOString(),
    });

    const listRes = await ticketMod.listSupportTicketsForAdmin(
      {
        isSuperAdmin: true,
        caller: superActor,
        agent: null,
        permissions: teamMod.getDefaultPermissionsForRole('administrador'),
        authorizedDepartmentIds: ['*'],
      },
      { page: 1, pageSize: 20 }
    );

    const legacyItem = listRes.items.find((i) => i.id === 'legacy_ticket_email');
    expect(legacyItem?.solicitante_nome).toBe('Administrador de Escola Teste');
  });

  it('nunca publica resposta vazia da IA e encaminha imediatamente ao especialista humano + notifica solicitante e funcionário', async () => {
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );
    const { agent: humanStaff } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Madara Uchiha',
        email: 'madara.vazio@sge.edu.mz',
        departamento_id: geral.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
      },
      superActor
    );

    await aiMod.createSupportAiAgent(
      {
        tenant_id: 'global',
        nome: 'Uchiha',
        departamento_id: geral.id,
        fallback_departamento_id: geral.id,
        estado: 'activo',
        limite_simultaneo: 50,
        modelo: 'gemini-4-hydrogen',
        modo_execucao: 'gemini_direct',
        prompt_sistema: 'Responder apenas com certeza.',
        personalidade: 'Profissional',
        idioma_padrao: 'pt',
        max_turnos_ia: 2,
        usar_apenas_faq_autorizada: false,
        limiar_confianca: 0.7,
        auto_responder_tickets: true,
        palavras_chave_escalonamento: [],
      },
      superActor
    );

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        resposta: '   ',
        confianca: 0.92,
        escalonar_humano: false,
      }),
    });

    const created = await ticketMod.createSupportTicket(
      {
        tenant_id: 'tenant_a',
        assunto: 'Como cadastrar livro',
        categoria: 'Geral',
        departamento_id: geral.id,
        mensagem: 'Como cadastrar um livro na biblioteca digital?',
        canal: 'portal',
      },
      requesterDirector
    );

    expect(created.ticket.responsavel_id).toBe(humanStaff.id);
    expect(created.ticket.responsavel_tipo).toBe('humano');

    const msgs = Array.from(getColMap('support_messages').values()).filter(
      (m) => m.ticket_id === created.ticket.id && m.tipo === 'mensagem'
    );
    expect(msgs.every((m) => String(m.conteudo || '').trim().length > 0)).toBe(true);

    const notifs = Array.from(getColMap('notificacoes').values()).filter((n) => n.ticket_id === created.ticket.id);
    expect(notifs.some((n) => n.destinatario_id === requesterDirector.uid)).toBe(true);
    expect(
      notifs.some((n) => n.destinatario_email === 'madara.vazio@sge.edu.mz' && n.destinatario_role === 'suporte')
    ).toBe(true);
  });

  it('selecciona humano considerando disponibilidade, função e departamento conforme prioridade do pedido', async () => {
    const distMod = await import('../server/services/supportDistributionService');
    const { department: financas } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Finanças', padrao: false },
      superActor
    );

    const { agent: busyAdmin } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Supervisor Ocupado',
        email: 'sup.ocupado@sge.edu.mz',
        departamento_id: financas.id,
        funcao: 'supervisor',
        estado: 'activo',
        disponibilidade: 'ocupado',
        limite_simultaneo: 10,
      },
      superActor
    );
    const { agent: onlineAssist } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Assistente Online',
        email: 'assist.online@sge.edu.mz',
        departamento_id: financas.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
      },
      superActor
    );
    const { agent: onlineSup } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Supervisor Online',
        email: 'sup.online@sge.edu.mz',
        departamento_id: financas.id,
        funcao: 'supervisor',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
      },
      superActor
    );

    const normalPick = await distMod.pickBestHumanSpecialistForArea({
      ticket: {
        tenant_id: 'tenant_a',
        categoria: 'Geral',
        departamento_id: financas.id,
        prioridade: 'normal',
      },
      targetDepartmentId: financas.id,
      allowFallbackToOtherDepts: false,
    });
    expect(normalPick.agent?.id).toBe(onlineAssist.id);
    expect(normalPick.agent?.id).not.toBe(busyAdmin.id);

    const urgentPick = await distMod.pickBestHumanSpecialistForArea({
      ticket: {
        tenant_id: 'tenant_a',
        categoria: 'Geral',
        departamento_id: financas.id,
        prioridade: 'urgente',
      },
      targetDepartmentId: financas.id,
      allowFallbackToOtherDepts: false,
    });
    expect(urgentPick.agent?.id).toBe(onlineSup.id);
  });

  it('reconcilia must_reset_password obsoleto em support_agents quando users já completou a alteração de senha', async () => {
    const authMod = await import('../server/middleware/auth');
    const { department: geral } = await teamMod.createSupportDepartment(
      { tenant_id: 'global', nome: 'Geral', padrao: true },
      superActor
    );

    const { agent } = await teamMod.createSupportAgent(
      {
        tenant_id: 'global',
        nome: 'Madara Uchiha',
        email: 'madara.sync@sge.edu.mz',
        departamento_id: geral.id,
        funcao: 'assistente',
        estado: 'activo',
        disponibilidade: 'online',
        limite_simultaneo: 10,
      },
      superActor
    );

    await makeDocRef('users', agent.uid!).set({
      id: agent.uid!,
      uid: agent.uid!,
      email: 'madara.sync@sge.edu.mz',
      nome: 'Madara Uchiha',
      tipo: 'suporte',
      role: 'suporte',
      tenant_id: 'global',
      ativo: true,
      mustChangePassword: false,
      requer_alteracao_senha: false,
      passwordLastChangedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await makeDocRef('support_agents', agent.id).update({
      must_reset_password: true,
      credenciais_redefinidas_em: new Date(Date.now() - 60_000).toISOString(),
    });

    const resolved = await authMod.resolveUserAuthorizationFromFirestore({
      uid: agent.uid!,
      email: 'madara.sync@sge.edu.mz',
      bypassCache: true,
    });

    expect(resolved.role).toBe('suporte');
    expect(resolved.nome).toBe('Madara Uchiha');
    expect((resolved as { requiresPasswordReset?: boolean }).requiresPasswordReset).toBeUndefined();
    const updatedAgent = await makeDocRef('support_agents', agent.id).get();
    expect(updatedAgent.data()?.must_reset_password).toBe(false);
  });
});


