/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Serviço de dados sobre D1: executa consultas e escritas aplicando as políticas de acesso.
 * Sem dependências de framework (só tipos mínimos de D1) para poder ser testado com SQLite local.
 */

import {
  DbEngineError,
  MAX_LIMIT,
  MAX_WRITE_OPS,
  applyWrite,
  assertCollection,
  assertDocId,
  compileCount,
  compileQuery,
  compileWriteStatement,
  rowToDoc,
  type Doc,
  type QuerySpec,
  type SqlValue,
  type WriteOp,
} from '../shared/dbEngine';
import { authorize, planQuery, type Principal } from '../shared/dbPolicy';

export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
}
export interface D1ResultLike {
  results?: any[];
  meta?: { changes?: number };
}
export interface D1Like {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<D1ResultLike[]>;
}

export class AccessError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AccessError';
    this.status = status;
    this.code = code;
  }
}

const forbidden = (principal: Principal | null) =>
  principal
    ? new AccessError(403, 'forbidden', 'Sem permissão para esta operação.')
    : new AccessError(401, 'unauthenticated', 'Sessão necessária.');

/**
 * Falha deliberada (rebenta a transação do batch) quando a instrução anterior não alterou nenhuma linha.
 * Garante que o batch de escritas é tudo-ou-nada mesmo com conflitos de versão.
 */
const GUARD_SQL = 'SELECT CASE WHEN changes() = 0 THEN abs(-9223372036854775808) ELSE 1 END AS ok';
const CONFLICT_RE = /integer overflow|UNIQUE constraint|PRIMARY KEY/i;

function sanitizeSpec(raw: any, tenantId: string | null | undefined): QuerySpec {
  if (!raw || typeof raw !== 'object') throw new AccessError(400, 'invalid_request', 'Pedido inválido.');
  assertCollection(raw.collection);
  const spec: QuerySpec = {
    collection: raw.collection,
    filters: Array.isArray(raw.filters) ? raw.filters : [],
    orderBy: Array.isArray(raw.orderBy) ? raw.orderBy : [],
    limit: typeof raw.limit === 'number' ? raw.limit : undefined,
    startAfter: Array.isArray(raw.startAfter) ? raw.startAfter : undefined,
    startAfterId: typeof raw.startAfterId === 'string' ? raw.startAfterId : undefined,
    // O tenant NUNCA vem do cliente.
    tenantId: tenantId ?? null,
  };
  if (spec.filters!.length > 12 || spec.orderBy!.length > 3) {
    throw new AccessError(400, 'invalid_request', 'Consulta demasiado complexa.');
  }
  return spec;
}

const CREDENTIAL_COLLECTIONS = new Set(['users', 'superusers']);
const SECRET_FIELDS = ['passwordHash', 'salt', 'senha', 'password'] as const;

/** Segredos de credenciais nunca saem pela API genérica (apenas o servidor de autenticação os lê). */
function redact(collection: string, doc: Doc): Doc {
  if (!CREDENTIAL_COLLECTIONS.has(collection)) return doc;
  const data: Record<string, any> = { ...(doc as any) };
  for (const f of SECRET_FIELDS) delete data[f];
  return data as Doc;
}

/** Clientes não podem criar/alterar/apagar hashes de palavra-passe: isso só passa pelas rotas /api/auth. */
function touchesSecrets(collection: string, existing: Record<string, any> | null, next: Record<string, any> | null): boolean {
  if (!CREDENTIAL_COLLECTIONS.has(collection)) return false;
  return (['passwordHash', 'salt'] as const).some(
    (f) => JSON.stringify(existing?.[f] ?? null) !== JSON.stringify(next?.[f] ?? null),
  );
}

export async function runQuery(db: D1Like, principal: Principal | null, raw: unknown) {
  const collection = (raw as any)?.collection;
  assertCollection(collection);
  const plan = planQuery(principal, collection);
  if (!plan.allowed) throw forbidden(principal);

  const spec = sanitizeSpec(raw, plan.forceTenantId);
  const { sql, params } = compileQuery(spec);
  const [res] = await db.batch([db.prepare(sql).bind(...params)]);
  const rows: any[] = res.results ?? [];

  const docs: Doc[] = [];
  for (const row of rows) {
    const doc = rowToDoc(row);
    // Defesa em profundidade: nunca devolver documentos que a política recusaria.
    if (authorize({ principal, collection, id: doc.id, action: 'read', existing: doc, next: null })) docs.push(redact(collection, doc));
  }
  const requested = spec.limit ?? MAX_LIMIT;
  return { docs, truncated: rows.length >= Math.min(requested, MAX_LIMIT) && spec.limit === undefined };
}

export async function runCount(db: D1Like, principal: Principal | null, raw: unknown) {
  const collection = (raw as any)?.collection;
  assertCollection(collection);
  const plan = planQuery(principal, collection);
  if (!plan.allowed) throw forbidden(principal);
  const spec = sanitizeSpec(raw, plan.forceTenantId);
  const { sql, params } = compileCount(spec);
  const [res] = await db.batch([db.prepare(sql).bind(...params)]);
  return { count: Number(res.results?.[0]?.n ?? 0) };
}

export async function runGet(db: D1Like, principal: Principal | null, raw: any) {
  assertCollection(raw?.collection);
  assertDocId(raw?.id);
  const { collection, id } = raw as { collection: string; id: string };
  const [res] = await db.batch([
    db.prepare('SELECT id, data FROM documents WHERE collection = ? AND id = ?').bind(collection, id),
  ]);
  const row = res.results?.[0];
  if (!row) {
    if (!planQuery(principal, collection).allowed) throw forbidden(principal);
    return { exists: false as const, doc: null };
  }
  const doc = rowToDoc(row);
  if (!authorize({ principal, collection, id, action: 'read', existing: doc, next: null })) throw forbidden(principal);
  return { exists: true as const, doc: redact(collection, doc) };
}

export interface Slot {
  collection: string;
  id: string;
  initialVersion: number | null;
  initial: Doc | null;
  current: Record<string, any> | null; // null = inexistente/apagado
}

export const keyOf = (c: string, i: string) => `${c}\u0000${i}`;

export async function loadExisting(db: D1Like, keys: Array<{ collection: string; id: string }>) {
  const out = new Map<string, { doc: Doc; version: number }>();
  const CHUNK = 40;
  const stmts: D1StatementLike[] = [];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const part = keys.slice(i, i + CHUNK);
    const ph = part.map(() => '(?, ?)').join(', ');
    const params: SqlValue[] = part.flatMap((k) => [k.collection, k.id]);
    stmts.push(
      db
        .prepare(`SELECT collection, id, data, version FROM documents WHERE (collection, id) IN (VALUES ${ph})`)
        .bind(...params),
    );
  }
  if (!stmts.length) return out;
  const results = await db.batch(stmts);
  for (const r of results) {
    for (const row of r.results ?? []) out.set(keyOf(row.collection, row.id), { doc: rowToDoc(row), version: row.version });
  }
  return out;
}

function validateOps(raw: unknown): WriteOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new AccessError(400, 'invalid_request', 'Lista de operações vazia.');
  if (raw.length > MAX_WRITE_OPS) throw new AccessError(400, 'too_many_ops', `Máximo de ${MAX_WRITE_OPS} operações por pedido.`);
  return raw.map((o: any) => {
    if (!o || typeof o !== 'object' || !['set', 'update', 'delete'].includes(o.type)) {
      throw new AccessError(400, 'invalid_request', 'Operação de escrita inválida.');
    }
    assertCollection(o.collection);
    assertDocId(o.id);
    return o as WriteOp;
  });
}

export interface WriteResult {
  written: number;
  deleted: number;
}

export type AuthorizeFn = (a: {
  action: 'create' | 'update' | 'delete';
  collection: string;
  id: string;
  existing: Doc | null;
  next: Record<string, any> | null;
}) => void; // lança AccessError se não permitido

export function slotsFrom(
  keys: Array<{ collection: string; id: string }>,
  loaded: Map<string, { doc: Doc; version: number }>,
): Map<string, Slot> {
  const slots = new Map<string, Slot>();
  for (const k of keys) {
    const l = loaded.get(keyOf(k.collection, k.id));
    slots.set(keyOf(k.collection, k.id), {
      ...k,
      initialVersion: l?.version ?? null,
      initial: l?.doc ?? null,
      current: l ? { ...l.doc } : null,
    });
  }
  return slots;
}

/**
 * Aplica as operações, por ordem, em memória sobre os slots carregados e devolve as instruções SQL
 * (com guarda de versão). `authorizeFn` é opcional: o servidor (contexto de sistema) não a usa.
 */
export function planWrites(
  slots: Map<string, Slot>,
  ops: WriteOp[],
  nowMs: number,
  authorizeFn: AuthorizeFn | null,
): { statements: Array<{ sql: string; params: SqlValue[]; guard: boolean }>; written: number; deleted: number } {
  const nowIso = new Date(nowMs).toISOString();

  for (const op of ops) {
    const slot = slots.get(keyOf(op.collection, op.id))!;
    const existing = slot.current ? ({ ...slot.current, id: op.id } as Doc) : null;

    let next: Record<string, any> | null;
    try {
      next = applyWrite(existing, op, nowIso);
    } catch (e) {
      if (e instanceof DbEngineError && e.code === 'not_found') throw new AccessError(404, 'not_found', e.message);
      throw e;
    }

    if (op.type === 'delete') {
      if (!existing) continue; // apagar o que não existe é um no-op
      authorizeFn?.({ action: 'delete', collection: op.collection, id: op.id, existing, next: null });
    } else {
      authorizeFn?.({ action: existing ? 'update' : 'create', collection: op.collection, id: op.id, existing, next });
    }
    slot.current = next;
  }

  const statements: Array<{ sql: string; params: SqlValue[]; guard: boolean }> = [];
  let written = 0;
  let deleted = 0;
  for (const slot of slots.values()) {
    const finalDoc = slot.current;
    if (finalDoc === null && slot.initialVersion === null) continue;
    const first = ops.find((o) => o.collection === slot.collection && o.id === slot.id)!;
    const op: WriteOp = finalDoc === null ? { type: 'delete', collection: slot.collection, id: slot.id } : first;
    const stmt = compileWriteStatement(op, slot.initialVersion, finalDoc, nowMs);
    statements.push({ sql: stmt.sql, params: stmt.params, guard: stmt.expectChanges });
    if (finalDoc === null) deleted++;
    else written++;
  }
  return { statements, written, deleted };
}

/** Executa o plano de forma atómica; devolve true se houve conflito de versão (para repetir). */
export async function executePlan(
  db: D1Like,
  statements: Array<{ sql: string; params: SqlValue[]; guard: boolean }>,
  extraGuards: Array<{ sql: string; params: SqlValue[] }> = [],
): Promise<'ok' | 'conflict'> {
  const prepared: D1StatementLike[] = [];
  for (const g of extraGuards) prepared.push(db.prepare(g.sql).bind(...g.params));
  for (const st of statements) {
    prepared.push(db.prepare(st.sql).bind(...st.params));
    if (st.guard) prepared.push(db.prepare(GUARD_SQL));
  }
  try {
    await db.batch(prepared);
    return 'ok';
  } catch (e: any) {
    if (CONFLICT_RE.test(String(e?.message ?? e))) return 'conflict';
    throw e;
  }
}

/** Guarda que rebenta o batch se a versão atual de um documento lido for diferente da esperada. */
export function versionGuard(collection: string, id: string, version: number | null) {
  return {
    sql: `SELECT CASE WHEN (SELECT version FROM documents WHERE collection = ? AND id = ?) IS ? THEN 1 ELSE abs(-9223372036854775808) END AS ok`,
    params: [collection, id, version] as SqlValue[],
  };
}

export async function runWrites(
  db: D1Like,
  principal: Principal | null,
  rawOps: unknown,
  opts: { now?: () => number; maxAttempts?: number } = {},
): Promise<WriteResult> {
  const ops = validateOps(rawOps);
  const maxAttempts = opts.maxAttempts ?? 5;

  const authorizeFn: AuthorizeFn = (a) => {
    if (a.action !== 'delete' && touchesSecrets(a.collection, a.existing as any, a.next)) {
      throw forbidden(principal);
    }
    if (!authorize({ principal, collection: a.collection, id: a.id, action: a.action, existing: a.existing, next: a.next })) {
      throw forbidden(principal);
    }
  };

  for (let attempt = 1; ; attempt++) {
    const nowMs = (opts.now ?? Date.now)();
    const keys = [...new Map(ops.map((o) => [keyOf(o.collection, o.id), { collection: o.collection, id: o.id }])).values()];
    const slots = slotsFrom(keys, await loadExisting(db, keys));
    const plan = planWrites(slots, ops, nowMs, authorizeFn);
    if (!plan.statements.length) return { written: 0, deleted: 0 };

    const outcome = await executePlan(db, plan.statements);
    if (outcome === 'ok') return { written: plan.written, deleted: plan.deleted };
    if (attempt >= maxAttempts) throw new AccessError(409, 'conflict', 'Conflito de escrita concorrente. Tente novamente.');
  }
}
