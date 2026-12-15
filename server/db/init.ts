/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inicialização do driver D1 do servidor Node.
 *  - Produção/staging: API REST do D1 (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_API_TOKEN).
 *    Atenção: a API REST não documenta atomicidade de batch; em produção prefira correr no Worker com o binding `DB`.
 *  - Desenvolvimento/testes: SQLite local em `.data/sge.db` (SGE_SQLITE_PATH) com as migrações aplicadas.
 */

import fs from 'fs';
import path from 'path';
import { setStoreDriver, getStoreDriver } from './store';
import { createD1RestDriver } from './d1Rest';

export async function initStoreFromEnv(env: Record<string, string | undefined> = process.env): Promise<'d1-rest' | 'sqlite'> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId = env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken = env.CLOUDFLARE_API_TOKEN;

  if (accountId && databaseId && apiToken) {
    setStoreDriver(createD1RestDriver({ accountId, databaseId, apiToken }));
    return 'd1-rest';
  }

  if (env.NODE_ENV === 'production') {
    throw new Error(
      'D1 não configurado: defina CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID e CLOUDFLARE_API_TOKEN.'
    );
  }

  const { createSqliteD1 } = await import('./sqliteDriver');
  const file = path.resolve(env.SGE_SQLITE_PATH || path.join(process.cwd(), '.data', 'sge.db'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  setStoreDriver(createSqliteD1(file));
  return 'sqlite';
}

export { getStoreDriver };
