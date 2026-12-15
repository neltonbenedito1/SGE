/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Driver D1-compatível sobre node:sqlite. Usado em desenvolvimento local (ficheiro) e nos testes (memória).
 * O batch é transacional (tudo-ou-nada), tal como o `batch()` do D1 nos Workers.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { D1Like, D1StatementLike } from '../../src/worker/dataService';

class Stmt implements D1StatementLike {
  params: unknown[] = [];
  constructor(public sql: string) {}
  bind(...v: unknown[]) {
    const s = new Stmt(this.sql);
    s.params = v;
    return s;
  }
}

export type SqliteD1 = D1Like & { raw: DatabaseSync; beforeBatch?: () => void; atomicBatch: true };

export function applyMigrations(sqlite: DatabaseSync, dir: string): void {
  if (!existsSync(dir)) return;
  sqlite.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const done = sqlite.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(file);
    if (done) continue;
    sqlite.exec(readFileSync(join(dir, file), 'utf8'));
    sqlite.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
  }
}

export function createSqliteD1(path = ':memory:', migrationsDir = resolve(process.cwd(), 'migrations')): SqliteD1 {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const sqlite = new DatabaseSync(path);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  applyMigrations(sqlite, migrationsDir);

  const db: SqliteD1 = {
    raw: sqlite,
    atomicBatch: true,
    prepare: (sql: string) => new Stmt(sql),
    async batch(statements) {
      db.beforeBatch?.();
      const out: any[] = [];
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        for (const s of statements as Stmt[]) {
          const stmt = sqlite.prepare(s.sql);
          if (/^\s*(SELECT|WITH)/i.test(s.sql)) {
            out.push({ results: stmt.all(...(s.params as any[])) as any[], meta: { changes: 0 } });
          } else {
            const r = stmt.run(...(s.params as any[]));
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
