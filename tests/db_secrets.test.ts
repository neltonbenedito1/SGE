import { describe, it, expect } from 'vitest';
import { createSqliteD1 } from '../server/db/sqliteDriver';
import { runQuery, runGet, runWrites } from '../src/worker/dataService';

const admin = { uid: 'a1', email: 'a@x.co', role: 'admin', tenantId: 't1', isSuperAdmin: false };

describe('segredos de credenciais', () => {
  it('não saem em leituras e não podem ser escritos por clientes', async () => {
    const db = createSqliteD1();
    await db.batch([
      db.prepare("INSERT INTO documents (collection,id,data,created_at,updated_at) VALUES ('users','u1',?,'2026-01-01','2026-01-01')").bind(
        JSON.stringify({ tenant_id: 't1', email: 'u@x.co', role: 'docente', passwordHash: 'H', salt: 'S', senha_temporaria: 'tmp' }),
      ),
    ]);
    const q: any = await runQuery(db, admin, { collection: 'users', where: [] });
    expect(q.docs.length).toBe(1);
    expect(q.docs[0].passwordHash).toBe(undefined);
    expect(q.docs[0].salt).toBe(undefined);
    const g: any = await runGet(db, admin, { collection: 'users', id: 'u1' });
    expect(g.doc.passwordHash).toBe(undefined);

    let denied = false;
    try {
      await runWrites(db, admin, [{ type: 'update', collection: 'users', id: 'u1', data: { passwordHash: 'X' } }]);
    } catch (e: any) { denied = e.status === 403; }
    expect(denied).toBe(true);
    const raw: any = db.raw.prepare("SELECT json_extract(data,'$.passwordHash') h FROM documents WHERE id='u1'").get();
    expect(raw.h).toBe('H');
  });
});
