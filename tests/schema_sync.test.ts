import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { SCHEMA_STATEMENTS, SEED_STATEMENTS } from '../src/worker/schemaSql';
import { ensureSchema, __resetSchemaForTests } from '../src/worker/data';
import { createTestD1 } from './helpers/d1Sqlite';

const split = (file: string) =>
  readFileSync(file, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(/;\s*\n/).map((p) => p.trim().replace(/;$/, '').trim()).filter(Boolean);

describe('esquema embutido', () => {
  it('coincide com migrations/*.sql', () => {
    const files = readdirSync('migrations').sort();
    expect(SCHEMA_STATEMENTS).toEqual(split('migrations/' + files[0]));
    expect(SEED_STATEMENTS).toEqual(split('migrations/' + files[1]));
  });
  it('cria esquema e dados iniciais numa base vazia, uma única vez', async () => {
    __resetSchemaForTests();
    const db: any = createTestD1(false);
    await ensureSchema(db);
    const rows = (await db.batch([db.prepare("SELECT count(*) AS n FROM documents WHERE collection='planos'").bind()]))[0].results;
    expect(rows[0].n).toBe(3);
    await ensureSchema(db);
  });
});
