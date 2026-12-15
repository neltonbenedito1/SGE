/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Driver D1 por HTTP (API REST da Cloudflare) para o servidor Node fora do Worker.
 *
 * ATENÇÃO: a documentação da Cloudflare não garante que `batch` seja executado como uma transação
 * (diz apenas "executed as a batch"). O `batch()` dos bindings de Workers É transacional. Por isso:
 *  - em produção prefira o Worker com binding `DB`;
 *  - este driver serve para scripts, migrações e desenvolvimento. Escritas de 1 documento são atómicas
 *    por natureza; lotes/transações multi-documento podem ficar parcialmente aplicados se um falhar.
 */
import type { D1Like, D1StatementLike } from '../../src/worker/dataService';

export interface D1RestConfig {
  accountId: string;
  databaseId: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

class RestStmt implements D1StatementLike {
  params: unknown[] = [];
  constructor(public sql: string) {}
  bind(...v: unknown[]) {
    const s = new RestStmt(this.sql);
    s.params = v;
    return s;
  }
}

export function createD1RestDriver(cfg: D1RestConfig): D1Like & { atomicBatch: false } {
  const f = cfg.fetchImpl ?? fetch;
  const url = `${cfg.baseUrl ?? 'https://api.cloudflare.com/client/v4'}/accounts/${cfg.accountId}/d1/database/${cfg.databaseId}/query`;

  async function post(body: unknown): Promise<any[]> {
    const res = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiToken}` },
      body: JSON.stringify(body),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      const msg = json?.errors?.[0]?.message || `D1 REST HTTP ${res.status}`;
      throw new Error(msg);
    }
    return json.result as any[];
  }

  return {
    atomicBatch: false,
    prepare: (sql: string) => new RestStmt(sql),
    async batch(statements) {
      const list = (statements as RestStmt[]).map((s) => ({ sql: s.sql, params: s.params }));
      if (list.length === 1) return (await post(list[0])) as any;
      return (await post({ batch: list })) as any;
    },
  };
}
