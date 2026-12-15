/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fachada de documentos com a API do Firestore Admin (collection/doc/get/set/update/where/batch/
 * runTransaction/FieldValue) sobre D1. Permite que os ~20 ficheiros do servidor continuem a usar
 * `getFirestoreInstance()` sem alterações. Corre em contexto de sistema (sem políticas de acesso).
 */
import {
  DbEngineError,
  assertCollection,
  assertDocId,
  compileCount,
  compileQuery,
  rowToDoc,
  type Doc,
  type Filter,
  type FilterOp,
  type OrderBy,
  type QuerySpec,
  type WriteOp,
} from '../../src/shared/dbEngine';
import {
  executePlan,
  keyOf,
  loadExisting,
  planWrites,
  slotsFrom,
  versionGuard,
  type D1Like,
} from '../../src/worker/dataService';

let driver: D1Like | null = null;

export function setStoreDriver(d: D1Like | null): void {
  driver = d;
}
export function getStoreDriver(): D1Like {
  if (!driver) throw new Error('Base de dados D1 não inicializada (setStoreDriver).');
  return driver;
}

// ---------------------------------------------------------------------------
// FieldValue
// ---------------------------------------------------------------------------
export const FieldValue = {
  serverTimestamp: (): any => ({ __op: 'serverTimestamp' }),
  delete: (): any => ({ __op: 'deleteField' }),
  increment: (by: number): any => ({ __op: 'increment', by }),
};

function notFound(path: string): Error {
  const e: any = new Error(`5 NOT_FOUND: No document to update: ${path}`);
  e.code = 5;
  return e;
}

function serialize(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v && typeof (v as any).toDate === 'function') return (v as any).toDate().toISOString();
  if (v instanceof DocRef) return v.path;
  if (Array.isArray(v)) return v.map((x) => serialize(x) ?? null);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.__op === 'string') return o;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) if (val !== undefined) out[k] = serialize(val);
    return out;
  }
  return v;
}
const plain = (d: unknown) => serialize(d) as Record<string, unknown>;

// ---------------------------------------------------------------------------
// Escrita atómica com repetição em conflito
// ---------------------------------------------------------------------------
const MAX_ATTEMPTS = 25;
/** Recuo aleatório crescente: evita que contendores em conflito voltem a colidir em simultâneo. */
const backoff = (attempt: number) =>
  new Promise<void>((r) => setTimeout(r, Math.random() * Math.min(5 * 2 ** Math.min(attempt, 6), 200)));

async function commitOps(ops: WriteOp[]): Promise<void> {
  if (!ops.length) return;
  const db = getStoreDriver();
  for (let attempt = 1; ; attempt++) {
    const keys = [...new Map(ops.map((o) => [keyOf(o.collection, o.id), { collection: o.collection, id: o.id }])).values()];
    const slots = slotsFrom(keys, await loadExisting(db, keys));
    let plan;
    try {
      plan = planWrites(slots, ops, Date.now(), null);
    } catch (e: any) {
      if (e?.code === 'not_found') {
        const op = ops.find((o) => o.type === 'update');
        throw notFound(`${op?.collection}/${op?.id}`);
      }
      throw e;
    }
    if (!plan.statements.length) return;
    if ((await executePlan(db, plan.statements)) === 'ok') return;
    if (attempt >= MAX_ATTEMPTS) throw new Error('10 ABORTED: demasiados conflitos de escrita concorrente.');
    await backoff(attempt);
  }
}

// ---------------------------------------------------------------------------
// Snapshots e referências
// ---------------------------------------------------------------------------
export class DocSnap {
  constructor(public readonly ref: DocRef, private readonly _data: Record<string, any> | null) {}
  get id() {
    return this.ref.id;
  }
  get exists(): boolean {
    return this._data !== null;
  }
  data(): any {
    return this._data ? structuredClone(this._data) : undefined;
  }
  get(field: string): any {
    return this._data ? field.split('.').reduce((c: any, k) => (c == null ? undefined : c[k]), this._data) : undefined;
  }
}

export class QuerySnap {
  constructor(public readonly docs: QueryDocSnap[]) {}
  get size() {
    return this.docs.length;
  }
  get empty() {
    return this.docs.length === 0;
  }
  forEach(cb: (d: QueryDocSnap) => void) {
    this.docs.forEach(cb);
  }
}
export class QueryDocSnap extends DocSnap {}

export class DocRef {
  constructor(public readonly path: string) {}
  get id() {
    return this.path.split('/').pop()!;
  }
  get parent(): CollRef {
    return new CollRef(this.path.split('/').slice(0, -1).join('/'));
  }
  private get col() {
    return this.parent.path;
  }
  async get(): Promise<DocSnap> {
    const loaded = await loadExisting(getStoreDriver(), [{ collection: this.col, id: this.id }]);
    const hit = loaded.get(keyOf(this.col, this.id));
    return new DocSnap(this, hit ? stripId(hit.doc) : null);
  }
  async set(data: unknown, options?: { merge?: boolean }): Promise<void> {
    await commitOps([{ type: 'set', collection: this.col, id: this.id, data: plain(data), merge: !!options?.merge }]);
  }
  async update(dataOrField: unknown, ...rest: unknown[]): Promise<void> {
    let data: Record<string, unknown>;
    if (typeof dataOrField === 'string') {
      data = { [dataOrField]: serialize(rest[0]) };
      for (let i = 1; i < rest.length; i += 2) data[String(rest[i])] = serialize(rest[i + 1]);
    } else data = plain(dataOrField);
    await commitOps([{ type: 'update', collection: this.col, id: this.id, data }]);
  }
  async delete(): Promise<void> {
    await commitOps([{ type: 'delete', collection: this.col, id: this.id }]);
  }
  collection(name: string): CollRef {
    return new CollRef(`${this.path}/${name}`);
  }
}

function stripId(d: Doc): Record<string, any> {
  const { id: _id, ...rest } = d;
  return rest;
}

interface QState {
  filters: Filter[];
  orders: OrderBy[];
  limit?: number;
  cursor?: { snap?: DocSnap; values?: unknown[] };
}

export class Query {
  constructor(public readonly collectionPath: string, protected readonly state: QState = { filters: [], orders: [] }) {
    assertCollection(collectionPath);
  }
  protected derive(patch: Partial<QState>): Query {
    return new Query(this.collectionPath, { ...this.state, ...patch });
  }
  where(field: string, op: FilterOp, value: unknown): Query {
    return this.derive({ filters: [...this.state.filters, { field, op, value: serialize(value) }] });
  }
  orderBy(field: string, dir: 'asc' | 'desc' = 'asc'): Query {
    return this.derive({ orders: [...this.state.orders, { field, dir }] });
  }
  limit(n: number): Query {
    return this.derive({ limit: n });
  }
  startAfter(...args: unknown[]): Query {
    return this.derive({ cursor: args[0] instanceof DocSnap ? { snap: args[0] } : { values: args } });
  }
  private spec(): QuerySpec {
    const { filters, orders, limit, cursor } = this.state;
    const spec: QuerySpec = { collection: this.collectionPath, filters, orderBy: orders, limit };
    if (cursor?.snap) {
      spec.startAfter = orders.map((o) => serialize(o.field.split('.').reduce((c: any, k) => (c == null ? undefined : c[k]), cursor.snap!.data() ?? {})));
      spec.startAfterId = cursor.snap.id;
    } else if (cursor?.values) spec.startAfter = cursor.values.map((v) => serialize(v));
    return spec;
  }
  async get(): Promise<QuerySnap> {
    const { sql, params } = compileQuery(this.spec());
    const [res] = await getStoreDriver().batch([getStoreDriver().prepare(sql).bind(...params)]);
    return new QuerySnap(
      (res.results ?? []).map((row: any) => {
        const d = rowToDoc(row);
        return new QueryDocSnap(new DocRef(`${this.collectionPath}/${d.id}`), stripId(d));
      }),
    );
  }
  async count(): Promise<{ data: () => { count: number } }> {
    const { sql, params } = compileCount(this.spec());
    const [res] = await getStoreDriver().batch([getStoreDriver().prepare(sql).bind(...params)]);
    const count = Number(res.results?.[0]?.n ?? 0);
    return { data: () => ({ count }) };
  }
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function autoId(): string {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

export class CollRef extends Query {
  constructor(public readonly path: string) {
    super(path);
  }
  get id() {
    return this.path.split('/').pop()!;
  }
  doc(id?: string): DocRef {
    const real = id && id.trim() ? id.trim() : autoId();
    assertDocId(real);
    return new DocRef(`${this.path}/${real}`);
  }
  async add(data: unknown): Promise<DocRef> {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

// ---------------------------------------------------------------------------
// Batch e transações
// ---------------------------------------------------------------------------
const opTarget = (ref: DocRef) => ({ collection: ref.parent.path, id: ref.id });

export class Batch {
  private ops: WriteOp[] = [];
  set(ref: DocRef, data: unknown, options?: { merge?: boolean }) {
    this.ops.push({ type: 'set', ...opTarget(ref), data: plain(data), merge: !!options?.merge });
    return this;
  }
  update(ref: DocRef, data: unknown) {
    this.ops.push({ type: 'update', ...opTarget(ref), data: plain(data) });
    return this;
  }
  delete(ref: DocRef) {
    this.ops.push({ type: 'delete', ...opTarget(ref) });
    return this;
  }
  async commit(): Promise<void> {
    await commitOps(this.ops);
  }
}

class Transaction {
  reads = new Map<string, { collection: string; id: string; version: number | null; doc: Doc | null }>();
  ops: WriteOp[] = [];

  async get(ref: DocRef): Promise<DocSnap> {
    const t = opTarget(ref);
    const loaded = await loadExisting(getStoreDriver(), [t]);
    const hit = loaded.get(keyOf(t.collection, t.id));
    this.reads.set(keyOf(t.collection, t.id), { ...t, version: hit?.version ?? null, doc: hit?.doc ?? null });
    return new DocSnap(ref, hit ? stripId(hit.doc) : null);
  }
  set(ref: DocRef, data: unknown, options?: { merge?: boolean }) {
    this.ops.push({ type: 'set', ...opTarget(ref), data: plain(data), merge: !!options?.merge });
    return this;
  }
  update(ref: DocRef, data: unknown) {
    this.ops.push({ type: 'update', ...opTarget(ref), data: plain(data) });
    return this;
  }
  delete(ref: DocRef) {
    this.ops.push({ type: 'delete', ...opTarget(ref) });
    return this;
  }

  /** Confirma com validação otimista: tudo o que foi lido tem de manter a versão. */
  async commit(): Promise<'ok' | 'conflict'> {
    const db = getStoreDriver();
    const keys = [...new Map(this.ops.map((o) => [keyOf(o.collection, o.id), { collection: o.collection, id: o.id }])).values()];
    const needFresh = keys.filter((k) => !this.reads.has(keyOf(k.collection, k.id)));
    const loaded = await loadExisting(db, needFresh);
    for (const k of keys) {
      const r = this.reads.get(keyOf(k.collection, k.id));
      if (r && r.doc) loaded.set(keyOf(k.collection, k.id), { doc: r.doc, version: r.version! });
      else if (r) loaded.delete(keyOf(k.collection, k.id));
    }
    const slots = slotsFrom(keys, loaded);
    let plan;
    try {
      plan = planWrites(slots, this.ops, Date.now(), null);
    } catch (e: any) {
      if (e?.code === 'not_found') {
        const op = this.ops.find((o) => o.type === 'update');
        throw notFound(`${op?.collection}/${op?.id}`);
      }
      throw e;
    }
    const written = new Set(keys.map((k) => keyOf(k.collection, k.id)));
    const guards = [...this.reads.entries()]
      .filter(([k]) => !written.has(k))
      .map(([, r]) => versionGuard(r.collection, r.id, r.version));
    if (!plan.statements.length && !guards.length) return 'ok';
    return executePlan(db, plan.statements, guards);
  }
}

export const firestore = {
  collection: (path: string) => new CollRef(path),
  doc: (path: string) => new DocRef(path),
  batch: () => new Batch(),
  async runTransaction<T>(fn: (tx: Transaction) => Promise<T>, maxAttempts = MAX_ATTEMPTS): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const tx = new Transaction();
      const result = await fn(tx);
      if ((await tx.commit()) === 'ok') return result;
      if (attempt >= maxAttempts) throw new Error('10 ABORTED: transação abortada por conflitos concorrentes.');
      await backoff(attempt);
    }
  },
};

export type Store = typeof firestore;
export { DbEngineError };
