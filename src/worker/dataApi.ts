/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Rotas HTTP /api/db/* (Hono) sobre o serviço de dados D1.
 * O resolver de sessão é injetado (fase 3: autenticação própria). Sem resolver, nada é montado.
 */

import { Hono } from 'hono';
import { DbEngineError } from '../shared/dbEngine';
import type { Principal } from '../shared/dbPolicy';
import { AccessError, runCount, runGet, runQuery, runWrites, type D1Like } from './dataService';

export interface DataApiOptions<E> {
  getDb: (env: E) => D1Like;
  resolvePrincipal: (request: Request, env: E) => Promise<Principal | null>;
}

export function createDataApi<E extends object>(options: DataApiOptions<E>) {
  const api = new Hono<{ Bindings: E }>();

  async function handle(c: any, fn: (db: D1Like, principal: Principal | null, body: any) => Promise<unknown>) {
    try {
      const body = await c.req.json().catch(() => null);
      const principal = await options.resolvePrincipal(c.req.raw, c.env);
      const result = await fn(options.getDb(c.env), principal, body);
      return c.json({ ok: true, ...(result as object) });
    } catch (e: any) {
      if (e instanceof AccessError) return c.json({ ok: false, code: e.code, error: e.message }, e.status);
      if (e instanceof DbEngineError) return c.json({ ok: false, code: e.code, error: e.message }, 400);
      console.error('[db api]', e?.message || e);
      return c.json({ ok: false, code: 'internal_error', error: 'Erro interno na base de dados.' }, 500);
    }
  }

  api.post('/query', (c) => handle(c, (db, p, b) => runQuery(db, p, b)));
  api.post('/count', (c) => handle(c, (db, p, b) => runCount(db, p, b)));
  api.post('/get', (c) => handle(c, (db, p, b) => runGet(db, p, b)));
  api.post('/write', (c) => handle(c, (db, p, b) => runWrites(db, p, b?.ops)));

  return api;
}
