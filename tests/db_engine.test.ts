import { describe, it, expect, beforeEach } from 'vitest';
import { createTestD1 } from './helpers/d1Sqlite';
import { AccessError, runCount, runGet, runQuery, runWrites } from '../src/worker/dataService';
import { compileQuery, DbEngineError } from '../src/shared/dbEngine';
import type { Principal } from '../src/shared/dbPolicy';

const SUPER: Principal = { uid: 'su', isSuperAdmin: true, role: 'super_admin', tenantId: 'super-admin' };
const adminA: Principal = { uid: 'a1', role: 'admin', tenantId: 'A' };
const adminB: Principal = { uid: 'b1', role: 'admin', tenantId: 'B' };
const student: Principal = { uid: 's1', role: 'estudante', tenantId: 'A' };

let db: ReturnType<typeof createTestD1>;
const set = (collection: string, id: string, data: any, merge = false) => ({ type: 'set' as const, collection, id, data, merge });

beforeEach(async () => {
  db = createTestD1();
  await runWrites(db, SUPER, [
    set('estudantes', 'e1', { nome: 'Ana', tenant_id: 'A', classe: '7', ativo: true, tags: ['x', 'y'], nota: 10 }),
    set('estudantes', 'e2', { nome: 'Bruno', tenant_id: 'A', classe: '8', ativo: false, tags: ['y'], nota: 14 }),
    set('estudantes', 'e3', { nome: 'Carla', tenant_id: 'A', classe: '8', ativo: true, tags: [], nota: 12 }),
    set('estudantes', 'e4', { nome: 'Dinis', tenantId: 'B', classe: '7', ativo: true, nota: 9 }),
    set('estudantes', 'orfao', { nome: 'Sem tenant' }),
  ]);
});

describe('consultas', () => {
  it('isola por tenant (tenant_id e tenantId) e esconde documentos sem tenant', async () => {
    const a = await runQuery(db, adminA, { collection: 'estudantes' });
    expect(a.docs.map((d) => d.id).sort()).toEqual(['e1', 'e2', 'e3']);
    const b = await runQuery(db, adminB, { collection: 'estudantes' });
    expect(b.docs.map((d) => d.id)).toEqual(['e4']);
    const s = await runQuery(db, SUPER, { collection: 'estudantes' });
    expect(s.docs).toHaveLength(5);
  });

  it('o cliente não consegue contornar o tenant com filtros', async () => {
    const r = await runQuery(db, adminA, {
      collection: 'estudantes',
      tenantId: 'B',
      filters: [{ field: 'tenantId', op: '==', value: 'B' }],
    });
    expect(r.docs).toEqual([]);
  });

  it('filtros: ==, booleanos, in, !=, >=, array-contains, null', async () => {
    const q = (filters: any[]) => runQuery(db, adminA, { collection: 'estudantes', filters }).then((r) => r.docs.map((d) => d.id).sort());
    expect(await q([{ field: 'classe', op: '==', value: '8' }])).toEqual(['e2', 'e3']);
    expect(await q([{ field: 'ativo', op: '==', value: true }])).toEqual(['e1', 'e3']);
    expect(await q([{ field: 'classe', op: 'in', value: ['7', '9'] }])).toEqual(['e1']);
    expect(await q([{ field: 'classe', op: '!=', value: '7' }])).toEqual(['e2', 'e3']);
    expect(await q([{ field: 'nota', op: '>=', value: 12 }])).toEqual(['e2', 'e3']);
    expect(await q([{ field: 'tags', op: 'array-contains', value: 'y' }])).toEqual(['e1', 'e2']);
    expect(await q([{ field: 'tags', op: 'array-contains-any', value: ['x', 'zzz'] }])).toEqual(['e1']);
    expect(await q([{ field: 'id', op: '==', value: 'e2' }])).toEqual(['e2']);
    expect(await q([{ field: 'inexistente', op: '==', value: null }])).toEqual(['e1', 'e2', 'e3']);
    expect(await q([{ field: 'classe', op: 'in', value: [] }])).toEqual([]);
  });

  it('ordenação, limite e paginação por cursor', async () => {
    const spec = { collection: 'estudantes', orderBy: [{ field: 'nota', dir: 'desc' }], limit: 2 };
    const p1 = await runQuery(db, adminA, spec);
    expect(p1.docs.map((d) => d.id)).toEqual(['e2', 'e3']);
    const last = p1.docs[p1.docs.length - 1];
    const p2 = await runQuery(db, adminA, { ...spec, startAfter: [last.nota], startAfterId: last.id });
    expect(p2.docs.map((d) => d.id)).toEqual(['e1']);
  });

  it('count respeita tenant e filtros', async () => {
    expect((await runCount(db, adminA, { collection: 'estudantes' })).count).toBe(3);
    expect((await runCount(db, adminA, { collection: 'estudantes', filters: [{ field: 'ativo', op: '==', value: true }] })).count).toBe(2);
  });

  it('rejeita nomes de campo/coleção maliciosos (injeção)', () => {
    expect(() => compileQuery({ collection: 'estudantes', filters: [{ field: 'a"); DROP TABLE documents;--', op: '==', value: 1 }] })).toThrow(DbEngineError);
    expect(() => compileQuery({ collection: "x'; DROP TABLE documents;--" })).toThrow(DbEngineError);
    expect(() => compileQuery({ collection: 'x', filters: [{ field: 'a', op: '==', value: { $gt: 1 } as any }] })).toThrow(DbEngineError);
  });

  it('respeita o limite de parâmetros do D1', () => {
    const filters = Array.from({ length: 12 }, (_, i) => ({ field: `f${i}`, op: 'in' as const, value: Array.from({ length: 30 }, (_, j) => j) }));
    expect(() => compileQuery({ collection: 'x', filters })).toThrow(/parâmetros/);
  });
});

describe('escritas', () => {
  it('set / merge / update com caminhos, increment, serverTimestamp e deleteField', async () => {
    await runWrites(db, adminA, [set('configuracoes', 'c1', { tenant_id: 'A', tema: { cor: 'azul', fonte: 'x' }, n: 1 })]);
    await runWrites(db, adminA, [set('configuracoes', 'c1', { tema: { cor: 'verde' } }, true)]);
    let d = (await runGet(db, adminA, { collection: 'configuracoes', id: 'c1' })).doc!;
    expect(d.tema).toEqual({ cor: 'verde', fonte: 'x' });

    await runWrites(db, adminA, [
      { type: 'update', collection: 'configuracoes', id: 'c1', data: { 'tema.fonte': { __op: 'deleteField' }, n: { __op: 'increment', by: 5 }, 'novo.fundo.a': 1, quando: { __op: 'serverTimestamp' } } },
    ]);
    d = (await runGet(db, adminA, { collection: 'configuracoes', id: 'c1' })).doc!;
    expect(d.tema).toEqual({ cor: 'verde' });
    expect(d.n).toBe(6);
    expect(d.novo).toEqual({ fundo: { a: 1 } });
    expect(typeof d.quando).toBe('string');

  });

  it('update de documento inexistente devolve 404 e nada é escrito', async () => {
    await expect(runWrites(db, adminA, [
      set('turmas', 't1', { tenant_id: 'A' }),
      { type: 'update', collection: 'turmas', id: 'nao-existe', data: { x: 1 } },
    ])).rejects.toMatchObject({ status: 404 });
    expect((await runGet(db, adminA, { collection: 'turmas', id: 't1' })).exists).toBe(false);
  });

  it('batch é atómico: uma operação proibida cancela todas', async () => {
    await expect(runWrites(db, adminA, [
      set('turmas', 't1', { tenant_id: 'A' }),
      set('turmas', 't2', { tenant_id: 'B' }), // escrever noutro tenant
    ])).rejects.toMatchObject({ status: 403 });
    expect((await runCount(db, SUPER, { collection: 'turmas' })).count).toBe(0);
  });

  it('operações sequenciais sobre o mesmo documento no mesmo batch', async () => {
    await runWrites(db, adminA, [
      set('turmas', 't1', { tenant_id: 'A', n: 1 }),
      { type: 'update', collection: 'turmas', id: 't1', data: { n: { __op: 'increment', by: 2 } } },
    ]);
    expect((await runGet(db, adminA, { collection: 'turmas', id: 't1' })).doc!.n).toBe(3);
  });

  it('conflito concorrente é repetido automaticamente (incrementos não se perdem)', async () => {
    await runWrites(db, adminA, [set('turmas', 'c', { tenant_id: 'A', n: 0 })]);
    // 1.º batch = leitura; interferimos na 2.ª chamada (a escrita), simulando outro cliente
    let calls = 0;
    const original = db.batch.bind(db);
    db.batch = async (s) => {
      calls++;
      if (calls === 2) db.raw.exec(`UPDATE documents SET data = json_set(data,'$.n', 10), version = version + 1 WHERE collection='turmas' AND id='c'`);
      return original(s);
    };
    await runWrites(db, adminA, [{ type: 'update', collection: 'turmas', id: 'c', data: { n: { __op: 'increment', by: 1 } } }]);
    expect((await runGet(db, adminA, { collection: 'turmas', id: 'c' })).doc!.n).toBe(11);
  });

  it('conflito persistente devolve 409 sem escrita parcial', async () => {
    await runWrites(db, adminA, [set('turmas', 'c', { tenant_id: 'A', n: 0 }), set('turmas', 'd', { tenant_id: 'A', n: 0 })]);
    const original = db.batch.bind(db);
    let calls = 0;
    db.batch = async (s) => {
      calls++;
      if (calls % 2 === 0) db.raw.exec(`UPDATE documents SET version = version + 1 WHERE collection='turmas' AND id='c'`);
      return original(s);
    };
    await expect(runWrites(db, adminA, [
      { type: 'update', collection: 'turmas', id: 'd', data: { n: 1 } },
      { type: 'update', collection: 'turmas', id: 'c', data: { n: 1 } },
    ], { maxAttempts: 3 })).rejects.toMatchObject({ status: 409 });
    db.batch = original;
    expect((await runGet(db, adminA, { collection: 'turmas', id: 'd' })).doc!.n).toBe(0);
  });

  it('proíbe chaves de protótipo e documentos gigantes', async () => {
    await expect(runWrites(db, adminA, [set('turmas', 'p', JSON.parse('{"tenant_id":"A","__proto__":{"x":1}}'))])).rejects.toMatchObject({ code: 'invalid_field' });
    await runWrites(db, adminA, [set('turmas', 'q', { tenant_id: 'A' })]);
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'turmas', id: 'q', data: { 'a.__proto__.x': 1 } }])).rejects.toMatchObject({ code: 'invalid_field' });
    await expect(runWrites(db, adminA, [set('turmas', 'big', { tenant_id: 'A', blob: 'x'.repeat(950_000) })])).rejects.toMatchObject({ code: 'document_too_large' });
  });
});

describe('autorização (porte das firestore.rules)', () => {
  it('um tenant não lê nem altera dados de outro', async () => {
    await expect(runGet(db, adminB, { collection: 'estudantes', id: 'e1' })).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminB, [{ type: 'update', collection: 'estudantes', id: 'e1', data: { nome: 'hack' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminB, [{ type: 'delete', collection: 'estudantes', id: 'e1' }])).rejects.toMatchObject({ status: 403 });
  });

  it('não é possível mover um documento para outro tenant', async () => {
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'estudantes', id: 'e1', data: { tenant_id: 'B' } }])).rejects.toMatchObject({ status: 403 });
  });

  it('uma escola não consegue apropriar-se de documentos de outra (update nem set sobre o mesmo id)', async () => {
    // e4 pertence ao tenant B; adminA tenta passá-lo para A por update e por set (upsert) sobre o mesmo id
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'estudantes', id: 'e4', data: { tenantId: 'A' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [set('estudantes', 'e4', { nome: 'Roubado', tenant_id: 'A' })])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [set('estudantes', 'e4', { nome: 'Roubado', tenantId: 'A' }, true)])).rejects.toMatchObject({ status: 403 });
    const e4 = (await runGet(db, SUPER, { collection: 'estudantes', id: 'e4' })).doc!;
    expect(e4.nome).toBe('Dinis');
    expect(e4.tenantId).toBe('B');
  });

  it('sem sessão: 401; estudante não escreve em coleções de staff mas lê', async () => {
    await expect(runQuery(db, null, { collection: 'estudantes' })).rejects.toMatchObject({ status: 401 });
    expect((await runQuery(db, student, { collection: 'estudantes' })).docs).toHaveLength(3);
    await expect(runWrites(db, student, [set('estudantes', 'x', { tenant_id: 'A' })])).rejects.toMatchObject({ status: 403 });
  });

  it('coleções só-servidor e super-admin ficam fechadas ao cliente', async () => {
    await expect(runGet(db, adminA, { collection: 'user_access_tokens', id: 'x' })).rejects.toMatchObject({ status: 403 });
    await expect(runQuery(db, adminA, { collection: 'super_admin_gateways' })).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [set('stripe_events', 'e', { a: 1 })])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, SUPER, [set('stripe_events', 'e', { a: 1 })])).rejects.toMatchObject({ status: 403 });
  });

  it('planos: leitura pública, escrita só super admin', async () => {
    await runWrites(db, SUPER, [set('planos', 'p1', { nome: 'Basico' })]);
    expect((await runQuery(db, null, { collection: 'planos' })).docs).toHaveLength(1);
    await expect(runWrites(db, adminA, [set('planos', 'p2', { nome: 'x' })])).rejects.toMatchObject({ status: 403 });
  });

  it('users: não permite auto-promoção nem alterar tenant', async () => {
    await runWrites(db, SUPER, [set('users', 'a1', { email: 'a@x.mz', role: 'admin', tenant_id: 'A' }), set('users', 'u2', { email: 'u2@x.mz', role: 'docente', tenant_id: 'A' })]);
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'users', id: 'a1', data: { role: 'super_admin' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'users', id: 'u2', data: { role: 'super_admin' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'users', id: 'u2', data: { tenant_id: 'B' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, adminA, [set('users', 'u3', { email: 'x', role: 'admin', tenant_id: 'A', stripe_customer_id: 'cus_1' })])).rejects.toMatchObject({ status: 403 });
    await runWrites(db, adminA, [{ type: 'update', collection: 'users', id: 'a1', data: { nome: 'Novo Nome' } }]); // self ok
    await expect(runGet(db, adminB, { collection: 'users', id: 'a1' })).rejects.toMatchObject({ status: 403 });
  });

  it('tenants: admin não altera plano/estado nem Stripe', async () => {
    await runWrites(db, SUPER, [set('tenants', 'A', { nome: 'Escola A', status: 'ativo', plano_id: 'plano-basico' })]);
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'tenants', id: 'A', data: { plano_id: 'plano-plus' } }])).rejects.toMatchObject({ status: 403 });
    await runWrites(db, adminA, [{ type: 'update', collection: 'tenants', id: 'A', data: { nome: 'Escola A+' } }]);
    expect((await runGet(db, null, { collection: 'tenants', id: 'A' })).doc!.nome).toBe('Escola A+');
  });

  it('subcoleções de tenant só para membros', async () => {
    await runWrites(db, adminA, [set('tenants/A/historicoLeitura', 'h1', { livro: 1 })]);
    await expect(runWrites(db, adminB, [set('tenants/A/historicoLeitura', 'h2', { livro: 1 })])).rejects.toMatchObject({ status: 403 });
    expect((await runQuery(db, adminA, { collection: 'tenants/A/historicoLeitura' })).docs).toHaveLength(1);
    await expect(runQuery(db, adminB, { collection: 'tenants/A/historicoLeitura' })).rejects.toBeInstanceOf(AccessError);
  });

  it('logs_erros: qualquer um cria, só super lê', async () => {
    await runWrites(db, null, [set('logs_erros', 'l1', { msg: 'erro' })]);
    await expect(runQuery(db, adminA, { collection: 'logs_erros' })).rejects.toMatchObject({ status: 403 });
    expect((await runQuery(db, SUPER, { collection: 'logs_erros' })).docs).toHaveLength(1);
  });

  it('log_auditoria é só de acrescentar', async () => {
    await runWrites(db, adminA, [set('log_auditoria', 'a1', { tenant_id: 'A', acao: 'x' })]);
    await expect(runWrites(db, adminA, [{ type: 'update', collection: 'log_auditoria', id: 'a1', data: { acao: 'y' } }])).rejects.toMatchObject({ status: 403 });
    await expect(runWrites(db, SUPER, [{ type: 'delete', collection: 'log_auditoria', id: 'a1' }])).rejects.toMatchObject({ status: 403 });
  });
});
