/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Cliente de base de dados (Cloudflare D1 via API do Worker).
 * Mantém a API de documentos/coleções/consultas que o código já usava (collection, doc, query, where,
 * getDocs, setDoc, writeBatch, onSnapshot...) para a migração ser mecânica; fala apenas com o Worker (/api/db/*):
 * todos os pedidos vão para /api/db/*, onde o servidor aplica o isolamento por tenant.
 *
 * Diferenças de comportamento face ao Firestore:
 *  - onSnapshot usa polling (padrão 10 s, pausa com o separador oculto, refresca logo após escritas locais);
 *  - datas são guardadas como texto ISO (serverTimestamp() -> ISO do servidor);
 *  - consultas sem limite devolvem no máximo 1000 documentos.
 */

import type { Filter, FilterOp, OrderBy, QuerySpec, WriteOp } from '../shared/dbEngine';

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------

export type DocumentData = { [field: string]: any };
export type OrderByDirection = 'asc' | 'desc';
export type WhereFilterOp = FilterOp;
export type Unsubscribe = () => void;
export type WithFieldValue<T> = T | { [K in keyof T]?: any };
export type UpdateData<T> = Partial<T> & { [field: string]: any };
export interface SetOptions {
  merge?: boolean;
}

export interface Firestore {
  readonly type: 'd1';
}
export const db: Firestore = Object.freeze({ type: 'd1' as const });

export class DbError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'DbError';
    this.code = code;
    this.status = status;
  }
}
export { DbError as FirestoreError };

// ---------------------------------------------------------------------------
// Transporte
// ---------------------------------------------------------------------------

type AuthHeadersProvider = () => Promise<Record<string, string>> | Record<string, string>;
let authHeadersProvider: AuthHeadersProvider = () => ({});

/** A autenticação (fase 3) regista aqui como obter o cabeçalho Authorization. */
export function setDbAuthProvider(provider: AuthHeadersProvider): void {
  authHeadersProvider = provider;
}

let apiBase = '';
/** Útil em testes ou quando a API está noutro domínio. */
export function setDbApiBase(base: string): void {
  apiBase = base.replace(/\/+$/, '');
}

function mapError(status: number, code: string | undefined, message: string): DbError {
  const map: Record<number, string> = {
    400: 'invalid-argument',
    401: 'unauthenticated',
    403: 'permission-denied',
    404: 'not-found',
    409: 'aborted',
    413: 'invalid-argument',
    429: 'resource-exhausted',
  };
  return new DbError(map[status] ?? (status >= 500 ? 'unavailable' : 'unknown'), message || code || 'Erro na base de dados.', status);
}

async function call<T = any>(route: 'query' | 'count' | 'get' | 'write', body: unknown): Promise<T> {
  let res: Response;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(await authHeadersProvider()) };
    res = await fetch(`${apiBase}/api/db/${route}`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(body),
    });
  } catch (e: any) {
    throw new DbError('unavailable', e?.message || 'Sem ligação ao servidor.');
  }
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* corpo não-JSON */
  }
  if (!res.ok || !json?.ok) throw mapError(res.status, json?.code, json?.error);
  return json as T;
}

// ---------------------------------------------------------------------------
// Referências e consultas
// ---------------------------------------------------------------------------

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function autoId(): string {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

interface QueryState {
  filters: Filter[];
  orders: OrderBy[];
  limit?: number;
  cursor?: { snap?: DocumentSnapshot; values?: unknown[] };
}

export class Query<T = DocumentData, _Db = DocumentData> {
  readonly type: 'collection' | 'query' = 'query';
  /** @internal */ readonly state: QueryState;
  constructor(public readonly collectionPath: string, state?: QueryState) {
    this.state = state ?? { filters: [], orders: [] };
  }
}

export class CollectionReference<T = DocumentData, _Db = DocumentData> extends Query<T, _Db> {
  override readonly type = 'collection' as const;
  constructor(public readonly path: string) {
    super(path);
  }
  get id(): string {
    return this.path.split('/').pop()!;
  }
  get parent(): DocumentReference | null {
    const parts = this.path.split('/');
    return parts.length > 1 ? new DocumentReference(parts.slice(0, -1).join('/')) : null;
  }
}

export class DocumentReference<T = DocumentData, _Db = DocumentData> {
  readonly type = 'document' as const;
  constructor(public readonly path: string) {}
  get id(): string {
    return this.path.split('/').pop()!;
  }
  get parent(): CollectionReference<T, _Db> {
    return new CollectionReference<T, _Db>(this.path.split('/').slice(0, -1).join('/'));
  }
  get collectionPath(): string {
    return this.parent.path;
  }
}

function joinPath(first: string, rest: string[]): string {
  return [first, ...rest]
    .flatMap((s) => String(s).split('/'))
    .filter((s) => s.length > 0)
    .join('/');
}

export function collection(parent: Firestore | DocumentReference, path: string, ...more: string[]): CollectionReference {
  const full = parent instanceof DocumentReference ? joinPath(parent.path, [path, ...more]) : joinPath(path, more);
  if (full.split('/').length % 2 !== 1) throw new DbError('invalid-argument', `Caminho de coleção inválido: ${full}`);
  return new CollectionReference(full);
}

export function doc(parent: Firestore | CollectionReference, path?: string, ...more: string[]): DocumentReference {
  let full: string;
  if (parent instanceof CollectionReference) {
    full = path === undefined ? `${parent.path}/${autoId()}` : joinPath(parent.path, [path, ...more]);
  } else {
    if (path === undefined) throw new DbError('invalid-argument', 'doc() requer um caminho.');
    full = joinPath(path, more);
  }
  if (full.split('/').length % 2 !== 0) throw new DbError('invalid-argument', `Caminho de documento inválido: ${full}`);
  return new DocumentReference(full);
}

export class FieldPath {
  readonly segments: string[];
  constructor(...segments: string[]) {
    this.segments = segments;
  }
  static documentId(): FieldPath {
    return new FieldPath('__name__');
  }
  toString(): string {
    return this.segments.join('.');
  }
}
export function documentId(): FieldPath {
  return FieldPath.documentId();
}

export type QueryConstraint =
  | { kind: 'where'; field: string; op: FilterOp; value: unknown }
  | { kind: 'orderBy'; field: string; dir: OrderByDirection }
  | { kind: 'limit'; n: number }
  | { kind: 'startAfter'; snap?: DocumentSnapshot; values?: unknown[] };

export function where(field: string | FieldPath, op: WhereFilterOp, value: unknown): QueryConstraint {
  return { kind: 'where', field: String(field), op, value };
}
export function orderBy(field: string | FieldPath, dir: OrderByDirection = 'asc'): QueryConstraint {
  return { kind: 'orderBy', field: String(field), dir };
}
export function limit(n: number): QueryConstraint {
  return { kind: 'limit', n };
}
export function startAfter(...args: unknown[]): QueryConstraint {
  if (args[0] instanceof DocumentSnapshot) return { kind: 'startAfter', snap: args[0] };
  return { kind: 'startAfter', values: args };
}

export function query<T = DocumentData>(base: Query<T>, ...constraints: QueryConstraint[]): Query<T> {
  const state: QueryState = {
    filters: [...base.state.filters],
    orders: [...base.state.orders],
    limit: base.state.limit,
    cursor: base.state.cursor,
  };
  for (const c of constraints) {
    if (!c) continue;
    if (c.kind === 'where') state.filters.push({ field: c.field, op: c.op, value: normalizeValue(c.value) });
    else if (c.kind === 'orderBy') state.orders.push({ field: c.field, dir: c.dir });
    else if (c.kind === 'limit') state.limit = c.n;
    else state.cursor = { snap: c.snap, values: c.values };
  }
  return new Query<T>(base.collectionPath, state);
}

function normalizeValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v instanceof DocumentReference) return v.id;
  if (Array.isArray(v)) return v.map(normalizeValue);
  return v;
}

function readField(data: DocumentData, field: string): unknown {
  let cur: any = data;
  for (const seg of field.split('.')) {
    if (cur == null) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function toSpec(q: Query): Omit<QuerySpec, 'tenantId'> {
  const { filters, orders, limit: lim, cursor } = q.state;
  const spec: Omit<QuerySpec, 'tenantId'> = {
    collection: q.collectionPath,
    filters,
    orderBy: orders,
    limit: lim,
  };
  if (cursor?.snap) {
    spec.startAfter = orders.map((o) => normalizeValue(readField(cursor.snap!.data() ?? {}, o.field)));
    spec.startAfterId = cursor.snap.id;
  } else if (cursor?.values) {
    spec.startAfter = cursor.values.map(normalizeValue);
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export class DocumentSnapshot<T = DocumentData> {
  constructor(public readonly ref: DocumentReference<T>, private readonly _data: DocumentData | null) {}
  get id(): string {
    return this.ref.id;
  }
  exists(): this is QueryDocumentSnapshot<T> {
    return this._data !== null;
  }
  data(): T | undefined {
    return (this._data ?? undefined) as T | undefined;
  }
  get(field: string | FieldPath): any {
    return this._data ? readField(this._data, String(field)) : undefined;
  }
}

export class QueryDocumentSnapshot<T = DocumentData> extends DocumentSnapshot<T> {
  override data(): T {
    return super.data() as T;
  }
}

export interface DocumentChange<T = DocumentData> {
  type: 'added' | 'modified' | 'removed';
  doc: QueryDocumentSnapshot<T>;
  oldIndex: number;
  newIndex: number;
}

export class QuerySnapshot<T = DocumentData> {
  constructor(
    public readonly docs: QueryDocumentSnapshot<T>[],
    private readonly changes: DocumentChange<T>[],
  ) {}
  get size(): number {
    return this.docs.length;
  }
  get empty(): boolean {
    return this.docs.length === 0;
  }
  forEach(cb: (d: QueryDocumentSnapshot<T>) => void): void {
    this.docs.forEach(cb);
  }
  docChanges(): DocumentChange<T>[] {
    return this.changes;
  }
}

function toQuerySnapshot(rawDocs: DocumentData[], collectionPath: string, prev?: QueryDocumentSnapshot[]): QuerySnapshot {
  const docs = rawDocs.map((d) => new QueryDocumentSnapshot(new DocumentReference(`${collectionPath}/${d.id}`), d));
  const changes: DocumentChange[] = [];
  if (!prev) {
    docs.forEach((d, i) => changes.push({ type: 'added', doc: d, oldIndex: -1, newIndex: i }));
  } else {
    const before = new Map(prev.map((d, i) => [d.id, { d, i }]));
    const after = new Set(docs.map((d) => d.id));
    docs.forEach((d, i) => {
      const old = before.get(d.id);
      if (!old) changes.push({ type: 'added', doc: d, oldIndex: -1, newIndex: i });
      else if (JSON.stringify(old.d.data()) !== JSON.stringify(d.data())) {
        changes.push({ type: 'modified', doc: d, oldIndex: old.i, newIndex: i });
      }
    });
    prev.forEach((d, i) => {
      if (!after.has(d.id)) changes.push({ type: 'removed', doc: d, oldIndex: i, newIndex: -1 });
    });
  }
  return new QuerySnapshot(docs, changes);
}

// ---------------------------------------------------------------------------
// Leituras
// ---------------------------------------------------------------------------

async function fetchDocs(q: Query): Promise<DocumentData[]> {
  const res = await call<{ docs: DocumentData[]; truncated?: boolean }>('query', toSpec(q));
  if (res.truncated) {
    console.warn(`[db] Consulta a "${q.collectionPath}" truncada em ${res.docs.length} documentos. Adicione limit()/paginação.`);
  }
  return res.docs;
}

async function fetchDoc(ref: DocumentReference): Promise<DocumentData | null> {
  const res = await call<{ exists: boolean; doc: DocumentData | null }>('get', {
    collection: ref.collectionPath,
    id: ref.id,
  });
  return res.exists ? res.doc : null;
}

export async function getDocs<T = DocumentData>(q: Query<T>): Promise<QuerySnapshot<T>> {
  return toQuerySnapshot(await fetchDocs(q), q.collectionPath) as QuerySnapshot<T>;
}

export async function getDoc<T = DocumentData>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>> {
  return new DocumentSnapshot<T>(ref, await fetchDoc(ref));
}
export const getDocFromServer = getDoc;

export async function getCountFromServer(q: Query): Promise<{ data: () => { count: number } }> {
  const spec = toSpec(q);
  const res = await call<{ count: number }>('count', spec);
  return { data: () => ({ count: res.count }) };
}

// ---------------------------------------------------------------------------
// Escritas
// ---------------------------------------------------------------------------

export function serverTimestamp(): any {
  return { __op: 'serverTimestamp' };
}
export function increment(by: number): any {
  return { __op: 'increment', by };
}
export function deleteField(): any {
  return { __op: 'deleteField' };
}

function serialize(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v instanceof DocumentReference) return v.path;
  if (Array.isArray(v)) return v.map((x) => serialize(x) ?? null);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) out[k] = serialize(val);
    }
    return out;
  }
  return v;
}

function plainData(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new DbError('invalid-argument', 'Os dados do documento devem ser um objeto.');
  }
  return serialize(data) as Record<string, unknown>;
}

function updatePayload(first: unknown, rest: unknown[]): Record<string, unknown> {
  if (typeof first === 'string' || first instanceof FieldPath) {
    if (rest.length % 2 !== 1) throw new DbError('invalid-argument', 'updateDoc(campo, valor, ...) requer pares campo/valor.');
    const out: Record<string, unknown> = { [String(first)]: serialize(rest[0]) };
    for (let i = 1; i < rest.length; i += 2) out[String(rest[i])] = serialize(rest[i + 1]);
    return out;
  }
  return plainData(first);
}

const writeListeners = new Map<string, Set<() => void>>();
function notifyWrites(ops: WriteOp[]): void {
  for (const path of new Set(ops.map((o) => o.collection))) {
    writeListeners.get(path)?.forEach((fn) => fn());
  }
}

async function commit(ops: WriteOp[]): Promise<void> {
  if (ops.length === 0) return;
  if (ops.length > 450) throw new DbError('invalid-argument', 'Máximo de 450 operações por lote.');
  await call('write', { ops });
  notifyWrites(ops);
}

const opBase = (ref: DocumentReference) => ({ collection: ref.collectionPath, id: ref.id });

export async function setDoc(ref: DocumentReference, data: unknown, options?: SetOptions): Promise<void> {
  await commit([{ type: 'set', ...opBase(ref), data: plainData(data), merge: !!options?.merge }]);
}

export async function updateDoc(ref: DocumentReference, fieldOrData: unknown, ...rest: unknown[]): Promise<void> {
  await commit([{ type: 'update', ...opBase(ref), data: updatePayload(fieldOrData, rest) }]);
}

export async function deleteDoc(ref: DocumentReference): Promise<void> {
  await commit([{ type: 'delete', ...opBase(ref) }]);
}

export async function addDoc(colRef: CollectionReference, data: unknown): Promise<DocumentReference> {
  const ref = doc(colRef);
  await setDoc(ref, data);
  return ref;
}

export class WriteBatch {
  private ops: WriteOp[] = [];
  private committed = false;
  private guard() {
    if (this.committed) throw new DbError('failed-precondition', 'O lote já foi confirmado.');
  }
  set(ref: DocumentReference, data: unknown, options?: SetOptions): this {
    this.guard();
    this.ops.push({ type: 'set', ...opBase(ref), data: plainData(data), merge: !!options?.merge });
    return this;
  }
  update(ref: DocumentReference, fieldOrData: unknown, ...rest: unknown[]): this {
    this.guard();
    this.ops.push({ type: 'update', ...opBase(ref), data: updatePayload(fieldOrData, rest) });
    return this;
  }
  delete(ref: DocumentReference): this {
    this.guard();
    this.ops.push({ type: 'delete', ...opBase(ref) });
    return this;
  }
  async commit(): Promise<void> {
    this.guard();
    this.committed = true;
    await commit(this.ops);
  }
}

export function writeBatch(_db?: Firestore): WriteBatch {
  return new WriteBatch();
}

// ---------------------------------------------------------------------------
// Tempo (quase) real por polling
// ---------------------------------------------------------------------------

let pollIntervalMs = 10_000;
const MAX_BACKOFF_MS = 60_000;

/** Intervalo base do polling dos listeners (ms). */
export function setPollingIntervalMs(ms: number): void {
  pollIntervalMs = Math.max(10, ms);
}

type Observer<S> = { next: (s: S) => void; error?: (e: DbError) => void };

function parseObserver<S>(args: unknown[]): Observer<S> {
  // Formas aceites: (next, error?) | ({ next, error }) | (options, next, error?) | (options, { next, error })
  let rest = args;
  const first = rest[0];
  if (first && typeof first === 'object' && !('next' in (first as object)) && !('error' in (first as object))) {
    rest = rest.slice(1); // descarta `options` (ex.: includeMetadataChanges)
  }
  const head = rest[0] as any;
  if (head && typeof head === 'object') return { next: head.next, error: head.error };
  return { next: head as (s: S) => void, error: rest[1] as ((e: DbError) => void) | undefined };
}

function poll<S>(opts: {
  watch: string;
  load: () => Promise<{ fingerprint: string; build: (prev: S | undefined) => S }>;
  observer: Observer<S>;
}): Unsubscribe {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let again = false;
  let lastFingerprint: string | null = null;
  let lastSnap: S | undefined;
  let failures = 0;

  const schedule = (delay: number) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(tick, delay);
  };
  const nextDelay = () => {
    const base = failures ? Math.min(pollIntervalMs * 2 ** failures, MAX_BACKOFF_MS) : pollIntervalMs;
    return base * (0.85 + Math.random() * 0.3);
  };
  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  async function tick() {
    if (stopped) return;
    if (hidden()) return schedule(nextDelay()); // separador oculto: não consulta
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    try {
      const res = await opts.load();
      if (stopped) return;
      failures = 0;
      if (res.fingerprint !== lastFingerprint) {
        lastFingerprint = res.fingerprint;
        lastSnap = res.build(lastSnap);
        opts.observer.next?.(lastSnap);
      }
    } catch (e: any) {
      if (stopped) return;
      const err = e instanceof DbError ? e : new DbError('unknown', e?.message || String(e));
      if (err.code === 'permission-denied' || err.code === 'unauthenticated' || err.code === 'invalid-argument') {
        opts.observer.error?.(err); // como no Firestore, erros definitivos terminam o listener
        stopped = true;
        cleanup();
        return;
      }
      failures = Math.min(failures + 1, 6);
    } finally {
      inFlight = false;
    }
    if (again) {
      again = false;
      return schedule(0);
    }
    schedule(nextDelay());
  }

  let debounce: ReturnType<typeof setTimeout> | undefined;
  const onLocalWrite = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => schedule(0), 100);
  };
  const onVisible = () => {
    if (!hidden()) schedule(0);
  };

  const set = writeListeners.get(opts.watch) ?? new Set();
  set.add(onLocalWrite);
  writeListeners.set(opts.watch, set);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  function cleanup() {
    clearTimeout(timer);
    clearTimeout(debounce);
    set.delete(onLocalWrite);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  }

  schedule(0);
  return () => {
    stopped = true;
    cleanup();
  };
}

export interface SnapshotListenOptions {
  includeMetadataChanges?: boolean;
}
type Next<S> = (snapshot: S) => void;
type OnError = (error: DbError) => void;
type SnapObserver<S> = { next?: Next<S>; error?: OnError; complete?: () => void };

export function onSnapshot<T = DocumentData, D = DocumentData>(q: Query<T, D>, onNext: Next<QuerySnapshot<T>>, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData, D = DocumentData>(q: Query<T, D>, options: SnapshotListenOptions, onNext: Next<QuerySnapshot<T>>, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData, D = DocumentData>(q: Query<T, D>, observer: SnapObserver<QuerySnapshot<T>>): Unsubscribe;
export function onSnapshot<T = DocumentData, D = DocumentData>(ref: DocumentReference<T, D>, onNext: Next<DocumentSnapshot<T>>, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData, D = DocumentData>(ref: DocumentReference<T, D>, options: SnapshotListenOptions, onNext: Next<DocumentSnapshot<T>>, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData, D = DocumentData>(ref: DocumentReference<T, D>, observer: SnapObserver<DocumentSnapshot<T>>): Unsubscribe;
export function onSnapshot(target: Query | DocumentReference, ...args: unknown[]): Unsubscribe {
  const observer = parseObserver<any>(args);

  if (target instanceof DocumentReference) {
    return poll<DocumentSnapshot>({
      watch: target.collectionPath,
      observer,
      load: async () => {
        const data = await fetchDoc(target);
        return {
          fingerprint: JSON.stringify(data),
          build: () => new DocumentSnapshot(target, data),
        };
      },
    });
  }

  return poll<QuerySnapshot>({
    watch: target.collectionPath,
    observer,
    load: async () => {
      const raw = await fetchDocs(target);
      return {
        fingerprint: JSON.stringify(raw),
        build: (prev) => toQuerySnapshot(raw, target.collectionPath, prev?.docs),
      };
    },
  });
}
