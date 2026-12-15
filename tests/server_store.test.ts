import { describe, it, expect, beforeEach } from 'vitest';
import { createSqliteD1, type SqliteD1 } from '../server/db/sqliteDriver';
import { setStoreDriver, firestore as db, FieldValue } from '../server/db/store';

let d1: SqliteD1;
beforeEach(() => {
  d1 = createSqliteD1(':memory:');
  setStoreDriver(d1);
});

describe('fachada Firestore-admin sobre D1', () => {
  it('set / get / exists (propriedade) / data() devolve cópia', async () => {
    const ref = db.collection('users').doc('u1');
    expect((await ref.get()).exists).toBe(false);
    expect((await ref.get()).data()).toBe(undefined);
    await ref.set({ email: 'a@x.mz', nome: 'Ana', perfil: { tema: 'escuro' } });
    const snap = await ref.get();
    expect(snap.exists).toBe(true);
    expect(snap.id).toBe('u1');
    expect(snap.data().email).toBe('a@x.mz');
    snap.data().perfil.tema = 'mexido'; // não pode afetar o armazenado
    expect((await ref.get()).data().perfil.tema).toBe('escuro');
    expect(snap.get('perfil.tema')).toBe('escuro');
    expect('id' in snap.data()).toBe(false);
  });

  it('merge, update com caminhos, FieldValue e documento inexistente', async () => {
    const ref = db.collection('users').doc('u1');
    await ref.set({ a: 1, sub: { x: 1 } });
    await ref.set({ b: 2, sub: { y: 2 } }, { merge: true });
    await ref.update({ 'sub.z': 3, a: FieldValue.increment(10), at: FieldValue.serverTimestamp() });
    await ref.update({ b: FieldValue.delete() });
    const d = (await ref.get()).data();
    expect(d.sub).toEqual({ x: 1, y: 2, z: 3 });
    expect(d.a).toBe(11);
    expect('b' in d).toBe(false);
    expect(typeof d.at).toBe('string');
    await expect(db.collection('users').doc('nao').update({ x: 1 })).rejects.toMatchObject({ code: 5 });
    await ref.delete();
    expect((await ref.get()).exists).toBe(false);
  });

  it('where / orderBy / limit / startAfter / count / add / subcoleções', async () => {
    const col = db.collection('estudantes');
    for (const [id, nota, ativo] of [['1', 10, true], ['2', 14, false], ['3', 12, true], ['4', 8, true]] as const) {
      await col.doc(id).set({ nota, ativo, email: `${id}@x.mz` });
    }
    expect((await col.where('ativo', '==', true).get()).size).toBe(3);
    expect((await col.where('ativo', '==', true).count()).data().count).toBe(3);
    expect((await col.where('email', '==', '2@x.mz').limit(1).get()).docs[0].id).toBe('2');
    const p1 = await col.orderBy('nota', 'desc').limit(2).get();
    expect(p1.docs.map((d) => d.id)).toEqual(['2', '3']);
    const p2 = await col.orderBy('nota', 'desc').startAfter(p1.docs[1]).limit(2).get();
    expect(p2.docs.map((d) => d.id)).toEqual(['1', '4']);
    expect((await col.get()).empty).toBe(false);
    expect((await db.collection('vazia').get()).empty).toBe(true);

    const added = await col.add({ nota: 1 });
    expect(added.id).toHaveLength(20);
    const sub = db.collection('tenants').doc('T').collection('historicoLeitura');
    await sub.doc('h1').set({ livro: 1 });
    expect((await sub.get()).docs[0].ref.path).toBe('tenants/T/historicoLeitura/h1');
    expect((await db.collection('tenants').get()).empty).toBe(true);
  });

  it('batch é tudo-ou-nada', async () => {
    await db.collection('c').doc('a').set({ n: 1 });
    const b = db.batch();
    b.set(db.collection('c').doc('b'), { n: 2 });
    b.update(db.collection('c').doc('inexistente'), { n: 3 });
    await expect(b.commit()).rejects.toMatchObject({ code: 5 });
    expect((await db.collection('c').doc('b').get()).exists).toBe(false);

    const ok = db.batch();
    ok.set(db.collection('c').doc('b'), { n: 2 }).update(db.collection('c').doc('a'), { n: 9 }).delete(db.collection('c').doc('b'));
    await ok.commit();
    expect((await db.collection('c').doc('a').get()).data().n).toBe(9);
    expect((await db.collection('c').doc('b').get()).exists).toBe(false);
  });
});

describe('transações', () => {
  it('leitura-modificação-escrita concorrente não perde atualizações', async () => {
    const ref = db.collection('contadores').doc('x');
    await ref.set({ n: 0 });
    const incr = () =>
      db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        await new Promise((r) => setTimeout(r, 5)); // força intercalação
        tx.update(ref, { n: s.data().n + 1 });
      });
    await Promise.all(Array.from({ length: 12 }, incr));
    expect((await ref.get()).data().n).toBe(12);
  });

  it('claim: só uma de várias transações concorrentes consegue reclamar o job', async () => {
    const job = db.collection('async_jobs').doc('j1');
    await job.set({ estado: 'pendente' });
    const claim = (worker: string) =>
      db.runTransaction(async (tx) => {
        const s = await tx.get(job);
        if (s.data().estado !== 'pendente') return false;
        tx.update(job, { estado: 'a_executar', worker });
        return true;
      });
    const results = await Promise.all(['w1', 'w2', 'w3', 'w4', 'w5'].map(claim));
    expect(results.filter(Boolean)).toHaveLength(1);
    const final = (await job.get()).data();
    expect(final.estado).toBe('a_executar');
    expect(['w1', 'w2', 'w3', 'w4', 'w5']).toContain(final.worker);
  });

  it('criação concorrente do mesmo documento: só uma vence (ex.: bootstrap)', async () => {
    const boot = db.collection('system_config').doc('bootstrap');
    const tryInit = (who: string) =>
      db.runTransaction(async (tx) => {
        const s = await tx.get(boot);
        if (s.exists) return false;
        tx.set(boot, { initialized: true, by: who });
        return true;
      });
    const res = await Promise.all(['a', 'b', 'c', 'd'].map(tryInit));
    expect(res.filter(Boolean)).toHaveLength(1);
  });

  it('um documento lido (e não escrito) que muda invalida a transação, que repete', async () => {
    const lido = db.collection('cfg').doc('lido');
    const alvo = db.collection('cfg').doc('alvo');
    await lido.set({ v: 1 });
    await alvo.set({ copia: 0 });
    let tentativas = 0;
    await db.runTransaction(async (tx) => {
      tentativas++;
      const s = await tx.get(lido);
      if (tentativas === 1) await lido.update({ v: 2 }); // outro cliente muda o documento lido
      tx.update(alvo, { copia: s.data().v });
    });
    expect(tentativas).toBe(2);
    expect((await alvo.get()).data().copia).toBe(2);
  });

  it('transação sem escritas e com leituras estáveis termina sem erro', async () => {
    const r = db.collection('cfg').doc('r');
    await r.set({ v: 1 });
    const out = await db.runTransaction(async (tx) => (await tx.get(r)).data().v);
    expect(out).toBe(1);
  });
});
