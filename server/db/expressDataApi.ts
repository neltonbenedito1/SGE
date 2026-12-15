/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Rotas /api/db/* para Express (query, count, get, write) sobre o D1.
 * A identidade vem do middleware de sessão própria (`optionalAuth`); a autorização por documento
 * é feita em `src/shared/dbPolicy.ts` dentro do serviço de dados.
 */

import { Router, type Request, type Response } from 'express';
import { optionalAuth } from '../middleware/auth';
import { verifyCsrfToken } from '../security/authManager';
import { getStoreDriver } from './store';
import { DbEngineError } from '../../src/shared/dbEngine';
import type { Principal } from '../../src/shared/dbPolicy';
import { AccessError, runCount, runGet, runQuery, runWrites } from '../../src/worker/dataService';

export function principalFromRequest(req: Request): Principal | null {
  const u = (req as any).user;
  if (!u?.uid) return null;
  const role = String(u.role || '');
  return {
    uid: String(u.uid),
    email: u.email ? String(u.email) : null,
    role,
    tenantId: u.tenant_id ? String(u.tenant_id) : null,
    isSuperAdmin: role === 'super_admin' || role === 'superadmin',
  };
}

export function createExpressDataApi(): Router {
  const router = Router();

  const handler =
    (fn: (db: ReturnType<typeof getStoreDriver>, p: Principal | null, body: any) => Promise<unknown>, mutating = false) =>
    async (req: Request, res: Response) => {
      try {
        const u = (req as any).user;
        if (u?.must_reset_password) {
          return res.status(403).json({ ok: false, code: 'permission-denied', error: 'Redefinição de senha obrigatória antes de prosseguir.' });
        }
        // Sessão por cookie exige CSRF em escritas; Bearer/token mobile são imunes.
        if (mutating && u && !req.headers['x-mobile-token'] && !verifyCsrfToken(req)) {
          return res.status(403).json({ ok: false, code: 'permission-denied', error: 'Falha de validação CSRF.' });
        }
        const result = await fn(getStoreDriver(), principalFromRequest(req), req.body);
        return res.json({ ok: true, ...(result as object) });
      } catch (e: any) {
        if (e instanceof AccessError) return res.status(e.status).json({ ok: false, code: e.code, error: e.message });
        if (e instanceof DbEngineError) return res.status(400).json({ ok: false, code: e.code, error: e.message });
        console.error('[db api]', e?.message || e);
        return res.status(500).json({ ok: false, code: 'internal_error', error: 'Erro interno na base de dados.' });
      }
    };

  router.use(optionalAuth);
  router.post('/query', handler((db, p, b) => runQuery(db, p, b)));
  router.post('/count', handler((db, p, b) => runCount(db, p, b)));
  router.post('/get', handler((db, p, b) => runGet(db, p, b)));
  router.post('/write', handler((db, p, b) => runWrites(db, p, b?.ops), true));
  return router;
}
