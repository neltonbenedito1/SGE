import { describe, it, expect, beforeEach } from 'vitest';
import { createSqliteD1 } from '../server/db/sqliteDriver';
import { setStoreDriver, firestore } from '../server/db/store';
import { bootstrapSuperAdmin, getBootstrapStatus, authenticateWebUser, ensureInitialSuperAdminWeb, getStartupError, __resetStartupCheckForTests } from '../src/worker/webAuth';
import { issueSession, getWebSession, deleteWebSession, revokeAllUserSessions, checkLockout, recordFailedLogin } from '../src/worker/webSession';
import { hashPasswordPBKDF2 } from '../src/worker/webCrypto';
import { hashPasswordPBKDF2 as nodeHash } from '../server/security/authManager';

const env = { SESSION_SIGNING_SECRET: 'x'.repeat(40) };

describe('Worker: autenticação sobre D1', () => {
  beforeEach(() => { setStoreDriver(createSqliteD1()); __resetStartupCheckForTests(); });

  it('PBKDF2 do Worker é idêntico ao do Node', async () => {
    expect(await hashPasswordPBKDF2('Segura#Senha2026', 'salt1')).toBe(nodeHash('Segura#Senha2026', 'salt1'));
  });

  it('super admin no arranque: cria uma vez, login funciona, não repõe', async () => {
    const e = { ...env, SUPERADMIN_EMAIL: 'Root@Escola.mz', SUPERADMIN_PASSWORD: 'Segura#Senha2026' };
    await ensureInitialSuperAdminWeb(e);
    expect((await getBootstrapStatus()).initialized).toBe(true);
    const u = await authenticateWebUser('root@escola.mz', 'Segura#Senha2026');
    expect(u?.role).toBe('super_admin');
    expect(await authenticateWebUser('root@escola.mz', 'errada')).toBe(null);
    __resetStartupCheckForTests();
    await ensureInitialSuperAdminWeb({ ...e, SUPERADMIN_PASSWORD: 'Outra#Senha2026xx' });
    expect(await authenticateWebUser('root@escola.mz', 'Outra#Senha2026xx')).toBe(null);
    expect((await firestore.collection('superusers').get()).size).toBe(1);
  });

  it('segredos com espaços/quebra de linha no fim funcionam; palavra-passe fraca fica registada como erro', async () => {
    await ensureInitialSuperAdminWeb({ ...env, SUPERADMIN_EMAIL: ' root@escola.mz\n', SUPERADMIN_PASSWORD: 'Segura#Senha2026\n' });
    expect((await authenticateWebUser('root@escola.mz', 'Segura#Senha2026'))?.role).toBe('super_admin');
    setStoreDriver(createSqliteD1());
    __resetStartupCheckForTests();
    await ensureInitialSuperAdminWeb({ ...env, SUPERADMIN_EMAIL: 'x@escola.mz', SUPERADMIN_PASSWORD: 'fraca' });
    expect((await getBootstrapStatus()).initialized).toBe(false);
    expect(String(getStartupError()).length > 0).toBe(true);
  });

  it('bootstrap concorrente cria um único super admin', async () => {
    const mk = () => bootstrapSuperAdmin({ email: 'a@b.mz', password: 'Segura#Senha2026' }).then(() => 1, () => 0);
    const r = await Promise.all([mk(), mk(), mk()]);
    expect(r.reduce((a, b) => a + b, 0)).toBe(1);
    expect((await firestore.collection('superusers').get()).size).toBe(1);
  });

  it('sessão st1: válida, interoperável com o Node, revogável e adulteração rejeitada', async () => {
    const { token } = await issueSession(env, { userId: 'u1', role: 'admin', tenantId: 't1', email: 'a@x.mz', must_reset_password: false });
    const s = await getWebSession(env, token);
    expect(s?.userId).toBe('u1');
    expect(s?.tenantId).toBe('t1');
    const parts = token.split('.');
    const forged = `${parts[0]}.${Buffer.from(JSON.stringify({ uid: 'u1', rol: 'super_admin', tid: 't1', iat: Date.now(), exp: Date.now() + 1e6 })).toString('base64url')}.${parts[2]}`;
    expect(await getWebSession(env, forged)).toBe(null);
    expect(await getWebSession({ SESSION_SIGNING_SECRET: 'y'.repeat(40) }, token)).toBe(null);
    await deleteWebSession(token);
    expect(await getWebSession(env, token)).toBe(null);
  });

  it('revogação global invalida sessões anteriores mas não as novas', async () => {
    const a = await issueSession(env, { userId: 'u2', role: 'docente', tenantId: 't1', email: 'b@x.mz', must_reset_password: false });
    await revokeAllUserSessions('u2');
    expect(await getWebSession(env, a.token)).toBe(null);
    const b = await issueSession(env, { userId: 'u2', role: 'docente', tenantId: 't1', email: 'b@x.mz', must_reset_password: false });
    expect((await getWebSession(env, b.token))?.userId).toBe('u2');
  });

  it('sem segredo configurado falha de forma fechada', async () => {
    let failed = false;
    try { await issueSession({}, { userId: 'u', role: 'admin', tenantId: 't', email: 'e@x', must_reset_password: false }); } catch { failed = true; }
    expect(failed).toBe(true);
  });

  it('bloqueio após 5 falhas', async () => {
    for (let i = 0; i < 5; i++) await recordFailedLogin('ip::e@x.mz');
    expect((await checkLockout('ip::e@x.mz')).locked).toBe(true);
    expect((await checkLockout('outro::e@x.mz')).locked).toBe(false);
  });
});
