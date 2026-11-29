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

function makeQuery(
  col: string,
  filters: Array<{ field: string; op: string; val: any }> = [],
  maxLimit?: number
): any {
  return {
    where(field: string, op: string, val: any) {
      return makeQuery(col, [...filters, { field, op, val }], maxLimit);
    },
    limit(n: number) {
      return makeQuery(col, filters, n);
    },
    doc(id: string) {
      return makeDocRef(col, id);
    },
    async get() {
      const m = getColMap(col);
      let entries = Array.from(m.entries()).filter(([, val]) => {
        return filters.every((f) => {
          const v = val?.[f.field];
          if (f.op === '==') return v === f.val;
          return true;
        });
      });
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
const prevUseAdmin = process.env.USE_ADMIN_FIRESTORE;
const prevSvcJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

let faqMod: typeof import('../server/services/faqService');
let seedMod: typeof import('../server/services/faqSeedService');

describe('Catálogo FAQ & Artigos dos Módulos Tenant', () => {
  beforeAll(async () => {
    vi.resetModules();
    process.env.USE_ADMIN_FIRESTORE = 'true';
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';

    vi.doMock('firebase-admin/app', () => ({
      getApps: () => [{ name: 'mock-admin-app' }],
      initializeApp: () => ({ name: 'mock-admin-app' }),
    }));

    vi.doMock('firebase-admin/auth', () => ({
      getAuth: () => ({ verifyIdToken: vi.fn() }),
    }));

    vi.doMock('firebase-admin/firestore', () => ({
      getFirestore: () => ({
        collection: (col: string) => makeQuery(col),
      }),
    }));

    vi.doMock('../server/security/audit', () => ({
      recordAuditLog: mockRecordAuditLog,
    }));

    faqMod = await import('../server/services/faqService');
    seedMod = await import('../server/services/faqSeedService');
  });

  afterAll(() => {
    vi.doUnmock('firebase-admin/app');
    vi.doUnmock('firebase-admin/auth');
    vi.doUnmock('firebase-admin/firestore');
    vi.doUnmock('../server/security/audit');
    vi.resetModules();

    if (prevUseAdmin === undefined) delete process.env.USE_ADMIN_FIRESTORE;
    else process.env.USE_ADMIN_FIRESTORE = prevUseAdmin;
    if (prevSvcJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSvcJson;
  });

  beforeEach(() => {
    store.clear();
    mockRecordAuditLog.mockClear();
  });

  it('valida integridade estrutural, idioma sem emojis e cobertura dos módulos do catálogo', () => {
    const catIds = new Set(seedMod.TENANT_FAQ_SEED_CATEGORIES.map((c) => c.id));
    expect(seedMod.TENANT_FAQ_SEED_CATEGORIES.length).toBeGreaterThanOrEqual(10);
    expect(seedMod.TENANT_FAQ_SEED_ARTICLES.length).toBeGreaterThanOrEqual(30);

    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const cat of seedMod.TENANT_FAQ_SEED_CATEGORIES) {
      expect(emojiRegex.test(cat.nome)).toBe(false);
      expect(emojiRegex.test(cat.descricao)).toBe(false);
    }

    let faqCount = 0;
    let tutorialCount = 0;
    for (const art of seedMod.TENANT_FAQ_SEED_ARTICLES) {
      expect(catIds.has(art.categoria_id)).toBe(true);
      expect(art.titulo.trim().length).toBeGreaterThan(8);
      expect(faqMod.extractPlainText(faqMod.sanitizeRichTextHtml(art.resposta_html)).length).toBeGreaterThan(40);
      expect(art.palavras_chave.length).toBeGreaterThanOrEqual(3);
      expect(emojiRegex.test(art.titulo)).toBe(false);
      expect(emojiRegex.test(art.resposta_html)).toBe(false);
      if (art.tipo === 'faq') faqCount += 1;
      if (art.tipo === 'artigo_tutorial') tutorialCount += 1;
    }

    expect(faqCount).toBeGreaterThanOrEqual(20);
    expect(tutorialCount).toBeGreaterThanOrEqual(10);
  });

  it('executa seed idempotente sem duplicar nem sobrescrever edições existentes', async () => {
    const firstRun = await seedMod.seedTenantFaqCatalog();
    expect(firstRun.categoriesCreated).toBe(seedMod.TENANT_FAQ_SEED_CATEGORIES.length);
    expect(firstRun.articlesCreated).toBe(seedMod.TENANT_FAQ_SEED_ARTICLES.length);
    expect(firstRun.skippedExisting).toBe(0);

    // Simular edição manual de um artigo pelo Superadmin
    const sampleId = seedMod.TENANT_FAQ_SEED_ARTICLES[0].id;
    const articlesMap = getColMap('faq_articles');
    const edited = articlesMap.get(sampleId);
    edited.titulo = 'Título Personalizado pelo Superadmin';
    articlesMap.set(sampleId, edited);

    const secondRun = await seedMod.seedTenantFaqCatalog();
    expect(secondRun.categoriesCreated).toBe(0);
    expect(secondRun.articlesCreated).toBe(0);
    expect(secondRun.skippedExisting).toBe(
      seedMod.TENANT_FAQ_SEED_CATEGORIES.length + seedMod.TENANT_FAQ_SEED_ARTICLES.length
    );

    expect(articlesMap.get(sampleId).titulo).toBe('Título Personalizado pelo Superadmin');
  });

  it('expõe todas as categorias, FAQs e artigos para qualquer utilizador de qualquer tenant', async () => {
    await seedMod.ensureTenantFaqCatalogSeeded();

    const roles = ['tenant_admin', 'director', 'docente', 'estudante', 'pai', 'encarregado'] as const;
    for (const role of roles) {
      const caller = {
        uid: `uid_${role}`,
        email: `${role}@escola.edu.mz`,
        role: role as any,
        tenant_id: 'tenant-escola-maputo',
      };

      const categories = await faqMod.listPublicFaqCategories(caller);
      expect(categories.length).toBe(seedMod.TENANT_FAQ_SEED_CATEGORIES.length);

      const articlesRes = await faqMod.listPublicFaqArticles({ caller, pageSize: 50 });
      expect(articlesRes.total).toBe(seedMod.TENANT_FAQ_SEED_ARTICLES.length);
      expect(articlesRes.items.every((i) => i.visibilidade === 'todos' && i.estado === 'publicado')).toBe(true);
    }

    // Também disponível para utilizadores anónimos (sem sessão)
    const anonRes = await faqMod.listPublicFaqArticles({ pageSize: 50 });
    expect(anonRes.total).toBe(seedMod.TENANT_FAQ_SEED_ARTICLES.length);
  });
});
