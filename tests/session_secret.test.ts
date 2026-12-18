import { describe, it, expect } from 'vitest';
import { setStoreDriver } from '../server/db/store';
import { createTestD1 } from './helpers/d1Sqlite';
import { ensureSessionSecret, __resetSessionSecretForTests } from '../src/worker/sessionSecret';
import { issueSession, getWebSession } from '../src/worker/webSession';

describe('segredo de sessão', () => {
  it('gera e reutiliza um segredo guardado no D1 quando o do Worker não existe', async () => {
    const db = createTestD1();
    setStoreDriver(db as any);
    __resetSessionSecretForTests();
    const env: any = {};
    expect(await ensureSessionSecret(env)).toBe('database');
    const first = env.SESSION_SIGNING_SECRET;
    expect(first.length >= 32).toBe(true);

    // outra instância (sem cache) lê o mesmo segredo
    __resetSessionSecretForTests();
    const env2: any = {};
    await ensureSessionSecret(env2);
    expect(env2.SESSION_SIGNING_SECRET).toBe(first);

    // as sessões emitidas funcionam
    const { token } = await issueSession(env, { userId: 'u1', email: 'a@b.mz', role: 'admin', tenantId: 't1' } as any);
    expect((await getWebSession(env2, token)) !== null).toBe(true);
  });
  it('o segredo do Worker tem prioridade', async () => {
    setStoreDriver(createTestD1() as any);
    __resetSessionSecretForTests();
    const env: any = { SESSION_SIGNING_SECRET: 'x'.repeat(40) };
    expect(await ensureSessionSecret(env)).toBe('worker');
    expect(env.SESSION_SIGNING_SECRET).toBe('x'.repeat(40));
  });
});
