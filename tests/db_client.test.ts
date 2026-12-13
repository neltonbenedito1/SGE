import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestD1 } from './helpers/d1Sqlite';
import { AccessError, runCount, runGet, runQuery, runWrites } from '../src/worker/dataService';
import { DbEngineError } from '../src/shared/dbEngine';
import type { Principal } from '../src/shared/dbPolicy';
import {
  db, collection, doc, query, where, orderBy, limit, startAfter, documentId,
  getDocs, getDoc, getCountFromServer, setDoc, updateDoc, deleteDoc, addDoc, writeBatch,
  increment, serverTimestamp, deleteField, onSnapshot, setDbAuthProvider, setPollingIntervalMs,
  type QuerySnapshot,
} from '../src/lib/db';

const adminA: Principal = { uid: 'a1', role: 'admin', tenantId: 'A' };
const adminB: Principal = { uid: 'b1', role: 'admin', tenantId: 'B' };

let d1: ReturnType<typeof createTestD1>;
let current: Principal | null;
const realFetch = globalThis.fetch;

/** Faz de Worker: encaminha /api/db/* para o serviço real com o principal do momento. */
function installFetch() {
  globalThis.fetch = (async (url: string, init: any) => {
    const route = String(url).split('/api/db/')[1];
    const body = JSON.parse(init.body);
    const respond = (status: number, json: unknown) => ({ ok: status < 400, status, json: async () => json }) as any;
    try {
      let out: any;
      if (route === 'query') out = await runQuery(d1, current, body);
      else if (route === 'count') out = await runCount(d1, current, body);
      else if (route === 'get') out = await runGet(d1, current, body);
      else out = await runWrites(d1, current, body.ops);
      return respond(200, { ok: true, ...out });
    } catch (e: any) {
      if (e instanceof AccessError) return respond(e.status, { ok: false, code: e.code, error: e.message });
      if (e instanceof DbEngineError) return respond(400, { ok: false, code: e.code, error: e.message });
      return respond(500, { ok: false, error: String(e?.message || e) });
    }
  }) as any;
}

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout à espera de condição');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  d1 = createTestD1();
  current = adminA;
  installFetch();
  setPollingIntervalMs(40);
  setDbAuthProvider(() => ({}));
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('cliente: leituras e escritas', () => {
  it('setDoc / getDoc / getDocs com where, orderBy e limit', async () => {
    for (const [id, nome, nota] of [['1', 'Ana', 10], ['2', 'Bruno', 14], ['3', 'Carla', 12]] as const) {
      await setDoc(doc(db, 'estudantes', id), { nome, nota, tenant_id: 'A' });
    }
    const one = await getDoc(doc(db, 'estudantes', '2'));
    expect(one.exists()).toBe(true);
    expect(one.data()!.nome).toBe('Bruno');
    expect(one.id).toBe('2');
    expect((await getDoc(doc(db, 'estudantes', 'x'))).exists()).toBe(false);

    const snap = await getDocs(query(collection(db, 'estudantes'), where('nota', '>=', 11), orderBy('nota', 'desc'), limit(5)));
    expect(snap.docs.map((d) => d.id)).toEqual(['2', '3']);
    expect(snap.size).toBe(2);
    expect(snap.empty).toBe(false);
    let n = 0;
    snap.forEach(() => n++);
    expect(n).toBe(2);
    expect(snap.docs[0].ref.path).toBe('estudantes/2');
  });

  it('addDoc gera id, updateDoc (objeto, caminho e campo/valor), increment, serverTimestamp, deleteField', async () => {
    const ref = await addDoc(collection(db, 'turmas'), { nome: 'T1', n: 1, tenant_id: 'A', tema: { a: 1 } });
    expect(ref.id).toHaveLength(20);
    await updateDoc(ref, { n: increment(4), 'tema.b': 2, quando: serverTimestamp() });
    await updateDoc(ref, 'nome', 'T1-renomeada', 'extra', true);
    await updateDoc(ref, { 'tema.a': deleteField() });
    const d = (await getDoc(ref)).data()!;
    expect(d.n).toBe(5);
    expect(d.tema).toEqual({ b: 2 });
    expect(d.nome).toBe('T1-renomeada');
    expect(d.extra).toBe(true);
    expect(typeof d.quando).toBe('string');
    await deleteDoc(ref);
    expect((await getDoc(ref)).exists()).toBe(false);
  });

  it('setDoc com merge e Date serializada', async () => {
    const ref = doc(db, 'configuracoes', 'c1');
    await setDoc(ref, { tenant_id: 'A', a: 1, sub: { x: 1 } });
    await setDoc(ref, { b: 2, sub: { y: 2 }, em: new Date('2026-01-02T03:04:05.000Z'), ignorado: undefined }, { merge: true });
    const d = (await getDoc(ref)).data()!;
    expect(d.a).toBe(1);
    expect(d.b).toBe(2);
    expect(d.sub).toEqual({ x: 1, y: 2 });
    expect(d.em).toBe('2026-01-02T03:04:05.000Z');
    expect('ignorado' in d).toBe(false);
  });

  it('writeBatch confirma tudo-ou-nada e não pode ser reutilizado', async () => {
    const b = writeBatch(db);
    b.set(doc(db, 'turmas', 'a'), { tenant_id: 'A' });
    b.set(doc(db, 'turmas', 'b'), { tenant_id: 'A' });
    await b.commit();
    expect((await getCountFromServer(collection(db, 'turmas'))).data().count).toBe(2);
    await expect(b.commit()).rejects.toMatchObject({ code: 'failed-precondition' });

    const bad = writeBatch(db);
    bad.set(doc(db, 'turmas', 'c'), { tenant_id: 'A' });
    bad.set(doc(db, 'turmas', 'd'), { tenant_id: 'B' }); // outro tenant -> proibido
    await expect(bad.commit()).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await getCountFromServer(collection(db, 'turmas'))).data().count).toBe(2);
  });

  it('paginação com startAfter(snapshot), com e sem orderBy', async () => {
    for (let i = 1; i <= 5; i++) await setDoc(doc(db, 'estudantes', `id${i}`), { tenant_id: 'A', nota: i * 10 });

    const p1 = await getDocs(query(collection(db, 'estudantes'), orderBy('nota', 'desc'), limit(2)));
    expect(p1.docs.map((d) => d.id)).toEqual(['id5', 'id4']);
    const p2 = await getDocs(query(collection(db, 'estudantes'), orderBy('nota', 'desc'), startAfter(p1.docs[1]), limit(2)));
    expect(p2.docs.map((d) => d.id)).toEqual(['id3', 'id2']);

    const q1 = await getDocs(query(collection(db, 'estudantes'), limit(2)));
    expect(q1.docs.map((d) => d.id)).toEqual(['id1', 'id2']);
    const q2 = await getDocs(query(collection(db, 'estudantes'), startAfter(q1.docs[1]), limit(2)));
    expect(q2.docs.map((d) => d.id)).toEqual(['id3', 'id4']);
  });

  it('documentId() em filtros "in"', async () => {
    for (const id of ['x1', 'x2', 'x3']) await setDoc(doc(db, 'estudantes', id), { tenant_id: 'A' });
    const snap = await getDocs(query(collection(db, 'estudantes'), where(documentId(), 'in', ['x1', 'x3', 'nao'])));
    expect(snap.docs.map((d) => d.id)).toEqual(['x1', 'x3']);
  });

  it('subcoleções via collection(db, a, b, c)', async () => {
    await setDoc(doc(db, 'tenants', 'A', 'historicoLeitura', 'h1'), { livro: 7 });
    const snap = await getDocs(collection(db, 'tenants', 'A', 'historicoLeitura'));
    expect(snap.docs[0].ref.path).toBe('tenants/A/historicoLeitura/h1');
    expect(() => collection(db, 'tenants', 'A')).toThrow();
    expect(() => doc(db, 'tenants')).toThrow();
  });

  it('erros do servidor chegam com códigos compatíveis', async () => {
    current = adminB;
    await expect(getDoc(doc(db, 'user_access_tokens', 'x'))).rejects.toMatchObject({ code: 'permission-denied' });
    current = null;
    await expect(getDocs(collection(db, 'estudantes'))).rejects.toMatchObject({ code: 'unauthenticated' });
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as any;
    await expect(getDocs(collection(db, 'planos'))).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('isolamento visto pelo cliente', async () => {
    await setDoc(doc(db, 'estudantes', 'e1'), { tenant_id: 'A' });
    current = adminB;
    expect((await getDocs(collection(db, 'estudantes'))).empty).toBe(true);
    await expect(updateDoc(doc(db, 'estudantes', 'e1'), { x: 1 })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('o token vem do provider registado', async () => {
    let seen = '';
    const f = globalThis.fetch;
    globalThis.fetch = (async (u: string, init: any) => { seen = init.headers.Authorization; return f(u, init); }) as any;
    setDbAuthProvider(() => ({ Authorization: 'Bearer abc' }));
    await getDocs(collection(db, 'planos'));
    expect(seen).toBe('Bearer abc');
  });
});

describe('cliente: onSnapshot por polling', () => {
  it('emite estado inicial, reage a escritas locais e só emite quando algo muda', async () => {
    const seen: string[][] = [];
    const unsub = onSnapshot(query(collection(db, 'notificacoes'), orderBy('n')), (s: QuerySnapshot) => seen.push(s.docs.map((d) => d.id)));
    await until(() => seen.length === 1);
    expect(seen[0]).toEqual([]);

    await sleep(150); // vários ciclos sem alterações: nada novo
    expect(seen.length).toBe(1);

    await setDoc(doc(db, 'notificacoes', 'n1'), { tenant_id: 'A', n: 1 });
    await until(() => seen.length === 2);
    expect(seen[1]).toEqual(['n1']);

    // alteração feita "por outro cliente": detetada no ciclo seguinte
    d1.raw.exec(`INSERT INTO documents (collection,id,data,created_at,updated_at) VALUES ('notificacoes','n2','{"tenant_id":"A","n":2}',1,1)`);
    await until(() => seen.length === 3);
    expect(seen[2]).toEqual(['n1', 'n2']);
    unsub();
  });

  it('docChanges devolve added / modified / removed', async () => {
    const changes: string[] = [];
    await setDoc(doc(db, 'notificacoes', 'a'), { tenant_id: 'A', v: 1 });
    const unsub = onSnapshot(collection(db, 'notificacoes'), (s) => {
      s.docChanges().forEach((c) => changes.push(`${c.type}:${c.doc.id}`));
    });
    await until(() => changes.length === 1);
    await setDoc(doc(db, 'notificacoes', 'b'), { tenant_id: 'A', v: 1 });
    await until(() => changes.length === 2);
    await updateDoc(doc(db, 'notificacoes', 'a'), { v: 2 });
    await until(() => changes.length === 3);
    await deleteDoc(doc(db, 'notificacoes', 'b'));
    await until(() => changes.length === 4);
    expect(changes).toEqual(['added:a', 'added:b', 'modified:a', 'removed:b']);
    unsub();
  });

  it('listener de documento', async () => {
    const vals: any[] = [];
    const ref = doc(db, 'configuracoes', 'k');
    const unsub = onSnapshot(ref, (s) => vals.push(s.exists() ? s.data()!.v : null));
    await until(() => vals.length === 1);
    await setDoc(ref, { tenant_id: 'A', v: 1 });
    await until(() => vals.length === 2);
    expect(vals).toEqual([null, 1]);
    unsub();
  });

  it('erro definitivo chama onError e termina; unsubscribe pára o polling', async () => {
    current = adminB;
    const errors: string[] = [];
    onSnapshot(collection(db, 'super_admin_gateways'), () => {}, (e: any) => errors.push(e.code));
    await until(() => errors.length === 1);
    await sleep(150);
    expect(errors).toEqual(['permission-denied']);

    current = adminA;
    let calls = 0;
    const f = globalThis.fetch;
    globalThis.fetch = (async (u: string, i: any) => { calls++; return f(u, i); }) as any;
    const unsub = onSnapshot(collection(db, 'notificacoes'), () => {});
    await until(() => calls >= 2);
    unsub();
    const after = calls;
    await sleep(150);
    expect(calls).toBe(after);
  });

  it('falhas de rede não terminam o listener: recupera sozinho', async () => {
    const vals: number[] = [];
    const f = globalThis.fetch;
    let down = true;
    globalThis.fetch = (async (u: string, i: any) => { if (down) throw new TypeError('offline'); return f(u, i); }) as any;
    const unsub = onSnapshot(collection(db, 'planos'), (s) => vals.push(s.size));
    await sleep(120);
    expect(vals).toEqual([]);
    down = false;
    await until(() => vals.length === 1, 5000);
    expect(vals).toEqual([0]);
    unsub();
  });

  it('aceita as assinaturas (options, next, error) e observer', async () => {
    const a: number[] = [];
    const u1 = onSnapshot(collection(db, 'planos'), { includeMetadataChanges: true }, (s: QuerySnapshot) => a.push(s.size));
    const u2 = onSnapshot(collection(db, 'planos'), { next: (s: QuerySnapshot) => a.push(s.size) });
    await until(() => a.length === 2);
    u1(); u2();
  });
});
