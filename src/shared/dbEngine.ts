/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Motor de documentos sobre SQLite/D1 (substitui o Firestore).
 * Módulo puro (sem dependências de runtime): compila consultas para SQL parametrizado e
 * aplica escritas ao estilo Firestore (set/merge/update/delete + sentinelas).
 * Partilhado entre o Worker (D1) e os testes (node:sqlite).
 */

export type SqlValue = string | number | null;

export type FilterOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | 'not-in'
  | 'array-contains'
  | 'array-contains-any';

export interface Filter {
  field: string;
  op: FilterOp;
  value: unknown;
}

export interface OrderBy {
  field: string;
  dir?: 'asc' | 'desc';
}

export interface QuerySpec {
  collection: string;
  filters?: Filter[];
  orderBy?: OrderBy[];
  limit?: number;
  /** Valores dos campos de orderBy do último documento da página anterior. */
  startAfter?: unknown[];
  /** id do último documento da página anterior (desempate). */
  startAfterId?: string;
  /** Restrição imposta pelo servidor (isolamento por tenant). */
  tenantId?: string | null;
}

export interface Compiled {
  sql: string;
  params: SqlValue[];
}

export interface DocRow {
  collection: string;
  id: string;
  data: string;
  created_at: number;
  updated_at: number;
  version: number;
}

export type Doc = Record<string, any> & { id: string };

export class DbEngineError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DbEngineError';
    this.code = code;
  }
}

/** D1 aceita no máximo 100 parâmetros por consulta. */
export const MAX_PARAMS = 100;
export const MAX_IN_VALUES = 30;
export const MAX_LIMIT = 1000;
export const MAX_DOC_BYTES = 900_000;
export const MAX_WRITE_OPS = 450;

const COLLECTION_RE = /^[A-Za-z0-9_-]{1,100}(\/[A-Za-z0-9_-]{1,200}\/[A-Za-z0-9_-]{1,100})*$/;

export function assertCollection(collection: unknown): asserts collection is string {
  if (typeof collection !== 'string' || !COLLECTION_RE.test(collection)) {
    throw new DbEngineError('invalid_collection', 'Nome de coleção inválido.');
  }
}

export function assertDocId(id: unknown): asserts id is string {
  if (
    typeof id !== 'string' ||
    id.length < 1 ||
    id.length > 256 ||
    id === '.' ||
    id === '..' ||
    /[\/\u0000-\u001f]/.test(id)
  ) {
    throw new DbEngineError('invalid_id', 'Identificador de documento inválido.');
  }
}

function assertSegment(seg: string): void {
  if (!seg || seg.length > 128 || /["\\\u0000-\u001f]/.test(seg)) {
    throw new DbEngineError('invalid_field', `Nome de campo inválido: "${seg}".`);
  }
}

/** Caminho JSON do SQLite com cada segmento entre aspas: $."a"."b" */
export function jsonPath(segments: string[]): string {
  segments.forEach(assertSegment);
  return '$' + segments.map((s) => `."${s}"`).join('');
}

export function splitFieldPath(field: string): string[] {
  if (typeof field !== 'string' || !field) throw new DbEngineError('invalid_field', 'Campo vazio.');
  return field.split('.');
}

function bindValue(v: unknown): SqlValue {
  if (v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new DbEngineError('invalid_value', 'Número inválido.');
    return v;
  }
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  throw new DbEngineError('invalid_value', 'Valor de filtro não suportado (apenas escalares).');
}

interface Frag {
  sql: string;
  params: SqlValue[];
}

function fieldExpr(field: string): Frag {
  if (field === 'id' || field === '__name__') return { sql: 'id', params: [] };
  if (field === 'tenant_id' || field === 'tenantId') return { sql: 'tenant_id', params: [] };
  return { sql: 'json_extract(data, ?)', params: [jsonPath(splitFieldPath(field))] };
}

function compileFilter(f: Filter): Frag {
  const e = fieldExpr(f.field);
  const { sql: es, params: ep } = e;
  const wrap = (sql: string, params: SqlValue[]): Frag => ({ sql, params });

  switch (f.op) {
    case '==':
      if (f.value === null) return wrap(`${es} IS NULL`, [...ep]);
      return wrap(`${es} = ?`, [...ep, bindValue(f.value)]);
    case '!=':
      if (f.value === null) return wrap(`${es} IS NOT NULL`, [...ep]);
      return wrap(`(${es} IS NOT NULL AND ${es} != ?)`, [...ep, ...ep, bindValue(f.value)]);
    case '<':
    case '<=':
    case '>':
    case '>=':
      return wrap(`${es} ${f.op} ?`, [...ep, bindValue(f.value)]);
    case 'in':
    case 'not-in': {
      if (!Array.isArray(f.value) || f.value.length > MAX_IN_VALUES) {
        throw new DbEngineError('invalid_filter', `"in" aceita no máximo ${MAX_IN_VALUES} valores.`);
      }
      if (f.value.length === 0) return wrap(f.op === 'in' ? '0' : '1', []);
      const ph = f.value.map(() => '?').join(',');
      const vals = f.value.map(bindValue);
      if (f.op === 'in') return wrap(`${es} IN (${ph})`, [...ep, ...vals]);
      return wrap(`(${es} IS NOT NULL AND ${es} NOT IN (${ph}))`, [...ep, ...ep, ...vals]);
    }
    case 'array-contains': {
      if (f.field === 'id' || f.field === 'tenant_id' || f.field === 'tenantId') {
        throw new DbEngineError('invalid_filter', 'array-contains inválido para este campo.');
      }
      const p = jsonPath(splitFieldPath(f.field));
      return wrap(
        `(json_type(data, ?) = 'array' AND EXISTS (SELECT 1 FROM json_each(data, ?) WHERE value = ?))`,
        [p, p, bindValue(f.value)],
      );
    }
    case 'array-contains-any': {
      if (!Array.isArray(f.value) || f.value.length === 0 || f.value.length > MAX_IN_VALUES) {
        throw new DbEngineError('invalid_filter', `"array-contains-any" aceita 1 a ${MAX_IN_VALUES} valores.`);
      }
      const p = jsonPath(splitFieldPath(f.field));
      const ph = f.value.map(() => '?').join(',');
      return wrap(
        `(json_type(data, ?) = 'array' AND EXISTS (SELECT 1 FROM json_each(data, ?) WHERE value IN (${ph})))`,
        [p, p, ...f.value.map(bindValue)],
      );
    }
    default:
      throw new DbEngineError('invalid_filter', `Operador não suportado: ${(f as Filter).op}`);
  }
}

function compileWhere(spec: QuerySpec): Frag {
  assertCollection(spec.collection);
  const parts: string[] = ['collection = ?'];
  const params: SqlValue[] = [spec.collection];

  if (spec.tenantId !== undefined && spec.tenantId !== null) {
    parts.push('tenant_id = ?');
    params.push(spec.tenantId);
  }
  for (const f of spec.filters ?? []) {
    const c = compileFilter(f);
    parts.push(c.sql);
    params.push(...c.params);
  }
  for (const o of spec.orderBy ?? []) {
    const e = fieldExpr(o.field);
    if (e.sql !== 'id') {
      parts.push(`${e.sql} IS NOT NULL`);
      params.push(...e.params);
    }
  }
  return { sql: parts.join(' AND '), params };
}

export function compileQuery(spec: QuerySpec): Compiled {
  const where = compileWhere(spec);
  const params = [...where.params];
  let sql = `SELECT collection, id, data, created_at, updated_at, version FROM documents WHERE ${where.sql}`;

  const order = spec.orderBy ?? [];
  const dirs = new Set(order.map((o) => (o.dir === 'desc' ? 'desc' : 'asc')));
  if (dirs.size > 1) {
    throw new DbEngineError('invalid_order', 'Ordenação mista (asc/desc) não é suportada.');
  }
  const dir = dirs.has('desc') ? 'DESC' : 'ASC';

  if (spec.startAfter) {
    if (!Array.isArray(spec.startAfter) || spec.startAfter.length !== order.length) {
      throw new DbEngineError('invalid_cursor', 'Cursor inconsistente com a ordenação.');
    }
    const exprs = order.map((o) => fieldExpr(o.field));
    const lhs = [...exprs.map((e) => e.sql), 'id'].join(', ');
    const ph = [...exprs.map(() => '?'), '?'].join(', ');
    sql += ` AND (${lhs}) ${dir === 'ASC' ? '>' : '<'} (${ph})`;
    exprs.forEach((e) => params.push(...e.params));
    spec.startAfter.forEach((v) => params.push(bindValue(v)));
    params.push(typeof spec.startAfterId === 'string' ? spec.startAfterId : dir === 'ASC' ? '' : '￿');
  }

  const orderParts: string[] = [];
  for (const o of order) {
    const e = fieldExpr(o.field);
    orderParts.push(`${e.sql} ${dir}`);
    params.push(...e.params);
  }
  orderParts.push(`id ${dir}`);
  sql += ` ORDER BY ${orderParts.join(', ')}`;

  const limit = Math.min(Math.max(Math.floor(spec.limit ?? MAX_LIMIT), 1), MAX_LIMIT);
  sql += ` LIMIT ${limit}`;

  if (params.length > MAX_PARAMS) {
    throw new DbEngineError('too_many_params', 'Consulta demasiado complexa (limite de parâmetros do D1).');
  }
  return { sql, params };
}

export function compileCount(spec: QuerySpec): Compiled {
  const where = compileWhere(spec);
  if (where.params.length > MAX_PARAMS) {
    throw new DbEngineError('too_many_params', 'Consulta demasiado complexa (limite de parâmetros do D1).');
  }
  return { sql: `SELECT COUNT(*) AS n FROM documents WHERE ${where.sql}`, params: where.params };
}

export function rowToDoc(row: Pick<DocRow, 'id' | 'data'>): Doc {
  const parsed = JSON.parse(row.data);
  return { ...parsed, id: row.id };
}

// ---------------------------------------------------------------------------
// Escritas
// ---------------------------------------------------------------------------

export type WriteOp =
  | { type: 'set'; collection: string; id: string; data: Record<string, unknown>; merge?: boolean }
  | { type: 'update'; collection: string; id: string; data: Record<string, unknown> }
  | { type: 'delete'; collection: string; id: string };

export interface Sentinel {
  __op: 'increment' | 'serverTimestamp' | 'deleteField';
  by?: number;
}

export function isSentinel(v: unknown): v is Sentinel {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof (v as any).__op === 'string' &&
    ['increment', 'serverTimestamp', 'deleteField'].includes((v as any).__op)
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !isSentinel(v);
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeKey(k: string): string {
  if (FORBIDDEN_KEYS.has(k)) throw new DbEngineError('invalid_field', `Nome de campo proibido: "${k}".`);
  return k;
}

/** Converte um valor (recursivamente) para JSON puro, resolvendo sentinelas contra `current`. */
function resolveValue(v: unknown, current: unknown, nowIso: string): unknown {
  if (isSentinel(v)) {
    if (v.__op === 'serverTimestamp') return nowIso;
    if (v.__op === 'increment') {
      const by = Number(v.by);
      if (!Number.isFinite(by)) throw new DbEngineError('invalid_value', 'increment() requer um número.');
      return (typeof current === 'number' ? current : 0) + by;
    }
    return undefined; // deleteField
  }
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) {
    return v.map((x) => {
      const r = resolveValue(x, undefined, nowIso);
      return r === undefined ? null : r;
    });
  }
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    const cur = isPlainObject(current) ? current : {};
    for (const [k, val] of Object.entries(v)) {
      const r = resolveValue(val, cur[k], nowIso);
      if (r !== undefined) out[safeKey(k)] = r;
    }
    return out;
  }
  if (v === undefined) return undefined;
  if (typeof v === 'number' && !Number.isFinite(v)) {
    throw new DbEngineError('invalid_value', 'Número inválido.');
  }
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') {
    throw new DbEngineError('invalid_value', 'Tipo de valor não suportado.');
  }
  return v;
}

function mergeInto(target: Record<string, any>, patch: Record<string, unknown>, nowIso: string): void {
  for (const [k, v] of Object.entries(patch)) {
    safeKey(k);
    if (isSentinel(v)) {
      const r = resolveValue(v, target[k], nowIso);
      if (r === undefined) delete target[k];
      else target[k] = r;
    } else if (isPlainObject(v) && Object.keys(v).length > 0) {
      const base = isPlainObject(target[k]) ? { ...(target[k] as Record<string, unknown>) } : {};
      mergeInto(base, v, nowIso);
      target[k] = base;
    } else {
      const r = resolveValue(v, target[k], nowIso);
      if (r !== undefined) target[k] = r;
    }
  }
}

function stripId(data: Record<string, unknown>): Record<string, unknown> {
  return data;
}

/**
 * Calcula o documento resultante de uma escrita.
 * `existing` é o documento atual (sem `id` obrigatório) ou null. Devolve null para delete.
 */
export function applyWrite(
  existing: Record<string, any> | null,
  op: WriteOp,
  nowIso: string,
): Record<string, any> | null {
  assertCollection(op.collection);
  assertDocId(op.id);

  if (op.type === 'delete') return null;

  if (!isPlainObject(op.data)) {
    throw new DbEngineError('invalid_data', 'Os dados do documento devem ser um objeto.');
  }
  const base: Record<string, any> = existing ? { ...existing } : {};
  delete base.id;
  let next: Record<string, any>;

  if (op.type === 'set' && !op.merge) {
    next = resolveValue(stripId(op.data), undefined, nowIso) as Record<string, any>;
  } else if (op.type === 'set') {
    next = base;
    mergeInto(next, op.data, nowIso);
  } else {
    if (!existing) throw new DbEngineError('not_found', `Documento inexistente: ${op.collection}/${op.id}`);
    next = base;
    for (const [key, value] of Object.entries(op.data)) {
      const path = splitFieldPath(key).map(safeKey);
      let cursor: Record<string, any> = next;
      for (let i = 0; i < path.length - 1; i++) {
        const seg = path[i];
        if (!isPlainObject(cursor[seg])) cursor[seg] = {};
        else cursor[seg] = { ...(cursor[seg] as Record<string, unknown>) };
        cursor = cursor[seg];
      }
      const last = path[path.length - 1];
      const r = resolveValue(value, cursor[last], nowIso);
      if (r === undefined) delete cursor[last];
      else cursor[last] = r;
    }
  }

  const size = JSON.stringify(next).length;
  if (size > MAX_DOC_BYTES) {
    throw new DbEngineError('document_too_large', 'Documento excede o tamanho máximo permitido (use o R2 para ficheiros).');
  }
  return next;
}

export type WriteStatement = Compiled & { kind: 'insert' | 'update' | 'delete'; expectChanges: boolean };

/** Instrução SQL para persistir o resultado de uma escrita, com controlo otimista de versão. */
export function compileWriteStatement(
  op: WriteOp,
  existingVersion: number | null,
  next: Record<string, any> | null,
  nowMs: number,
): WriteStatement {
  if (op.type === 'delete') {
    if (existingVersion === null) {
      return {
        kind: 'delete',
        sql: 'DELETE FROM documents WHERE collection = ? AND id = ?',
        params: [op.collection, op.id],
        expectChanges: false,
      };
    }
    return {
      kind: 'delete',
      sql: 'DELETE FROM documents WHERE collection = ? AND id = ? AND version = ?',
      params: [op.collection, op.id, existingVersion],
      expectChanges: true,
    };
  }
  const json = JSON.stringify(next);
  if (existingVersion === null) {
    return {
      kind: 'insert',
      sql: 'INSERT INTO documents (collection, id, data, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, 1)',
      params: [op.collection, op.id, json, nowMs, nowMs],
      expectChanges: true,
    };
  }
  return {
    kind: 'update',
    sql: 'UPDATE documents SET data = ?, updated_at = ?, version = version + 1 WHERE collection = ? AND id = ? AND version = ?',
    params: [json, nowMs, op.collection, op.id, existingVersion],
    expectChanges: true,
  };
}
