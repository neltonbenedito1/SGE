/**
 * Adaptador de teste: expõe node:sqlite com a interface mínima do D1 (prepare/bind/batch).
 * O batch é transacional (tudo-ou-nada), como no D1.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { D1Like, D1StatementLike } from '../../src/worker/dataService';

class Stmt implements D1StatementLike {
  params: any[] = [];
  constructor(public sql: string) {}
  bind(...v: unknown[]) {
    const s = new Stmt(this.sql);
    s.params = v;
    return s;
  }
}

export function createTestD1(applySchema = true) {
  const sqlite = new DatabaseSync(':memory:');
  if (applySchema) sqlite.exec(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../migrations/0001_init.sql'), 'utf8'));

  const db: D1Like & { raw: DatabaseSync; beforeBatch?: () => void } = {
    raw: sqlite,
    prepare: (sql: string) => new Stmt(sql),
    async batch(statements) {
      db.beforeBatch?.();
      const out: any[] = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of statements as Stmt[]) {
          const stmt = sqlite.prepare(s.sql);
          if (/^\s*(SELECT|WITH)/i.test(s.sql)) {
            out.push({ results: stmt.all(...s.params) as any[], meta: { changes: 0 } });
          } else {
            const r = stmt.run(...s.params);
            out.push({ results: [], meta: { changes: Number(r.changes) } });
          }
        }
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return db;
}
