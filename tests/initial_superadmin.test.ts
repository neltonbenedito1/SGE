import { describe, it, expect, beforeEach } from 'vitest';
import { createSqliteD1 } from '../server/db/sqliteDriver';
import { setStoreDriver, firestore } from '../server/db/store';
import { ensureInitialSuperAdmin, checkBootstrapStatus } from '../server/security/bootstrapManager';
import { authenticateServerUser } from '../server/security/authManager';

describe('super admin inicial no arranque', () => {
  beforeEach(() => setStoreDriver(createSqliteD1()));

  it('sem variáveis não cria nada e o bootstrap continua aberto', async () => {
    const r = await ensureInitialSuperAdmin({});
    expect(r.reason).toBe('not_configured');
    expect((await checkBootstrapStatus()).allowsBootstrap).toBe(true);
  });

  it('cria, permite login, fecha o bootstrap e é idempotente (não repõe a senha)', async () => {
    const env = { SUPERADMIN_EMAIL: 'Admin@Escola.MZ', SUPERADMIN_PASSWORD: 'Segura#Senha2026' };
    const r = await ensureInitialSuperAdmin(env);
    expect(r.created).toBe(true);
    const u = await authenticateServerUser('admin@escola.mz', 'Segura#Senha2026');
    expect(u?.role).toBe('super_admin');
    expect((await checkBootstrapStatus()).initialized).toBe(true);

    const again = await ensureInitialSuperAdmin({ ...env, SUPERADMIN_PASSWORD: 'Outra#Senha2026x' });
    expect(again.reason).toBe('already_initialized');
    expect(await authenticateServerUser('admin@escola.mz', 'Outra#Senha2026x')).toBe(null);
    expect((await firestore.collection('superusers').get()).size).toBe(1);
  });

  it('arranques concorrentes criam um único super admin', async () => {
    const env = { SUPERADMIN_EMAIL: 'a@b.mz', SUPERADMIN_PASSWORD: 'Segura#Senha2026' };
    await Promise.all([ensureInitialSuperAdmin(env), ensureInitialSuperAdmin(env), ensureInitialSuperAdmin(env)]);
    expect((await firestore.collection('superusers').get()).size).toBe(1);
  });

  it('palavra-passe fraca não cria conta', async () => {
    const r = await ensureInitialSuperAdmin({ SUPERADMIN_EMAIL: 'a@b.mz', SUPERADMIN_PASSWORD: '123' });
    expect(r.created).toBe(false);
    expect((await firestore.collection('superusers').get()).size).toBe(0);
  });
});
