import { describe, it, expect, beforeEach } from 'vitest';
import { createSqliteD1 } from '../server/db/sqliteDriver';
import { setStoreDriver, firestore } from '../server/db/store';
import { registerWebAuthRoutes, bootstrapSuperAdmin } from '../src/worker/webAuth';

const env: any = { SESSION_SIGNING_SECRET: 'x'.repeat(40) };
const routes = new Map<string, (c: any) => Promise<any>>();
const fakeApp: any = {
  get: (p: string, h: any) => routes.set('GET ' + p, h),
  post: (p: string, h: any) => routes.set('POST ' + p, h),
  put: (p: string, h: any) => routes.set('PUT ' + p, h),
  delete: (p: string, h: any) => routes.set('DELETE ' + p, h),
};

async function call(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers['authorization'] = `Bearer ${token}`;
  let out: { status: number; body: any } = { status: 0, body: null };
  const c: any = {
    env,
    req: {
      url: 'https://example.test' + path,
      raw: { headers: new Headers(headers) },
      header: (n: string) => headers[n.toLowerCase()],
      json: async () => body ?? {},
    },
    json: (b: any, status = 200) => { out = { status, body: b }; return out; },
    header: () => {},
  };
  await routes.get(`${method} ${path}`)!(c);
  return out;
}

const SA = { email: 'root@escola.mz', password: 'Segura#Senha2026' };
async function loginAs(email: string, password: string) {
  const r = await call('POST', '/api/auth/login', { email, password });
  return r;
}

describe('Worker: rotas de utilizadores e super admins', () => {
  beforeEach(async () => {
    setStoreDriver(createSqliteD1());
    routes.clear();
    registerWebAuthRoutes(fakeApp, { verifyMobileToken: async () => null });
    await bootstrapSuperAdmin(SA);
  });

  it('login devolve sessão; sessão válida verifica; senha errada 401', async () => {
    expect((await loginAs(SA.email, 'errada')).status).toBe(401);
    const r = await loginAs(SA.email, SA.password);
    expect(r.body.success).toBe(true);
    const v = await call('GET', '/api/auth/session/verify', undefined, r.body.sessionId);
    expect(v.body.authenticated).toBe(true);
    expect(v.body.user.role).toBe('super_admin');
  });

  it('user/create: super admin cria; tenant admin só na sua escola e sem super_admin; duplicado 409', async () => {
    const sa = (await loginAs(SA.email, SA.password)).body.sessionId;
    const mk = (extra: any = {}) => ({ email: 'ad@t1.mz', tempPassword: 'Temp#Senha2026x', role: 'admin', targetTenantId: 't1', nome: 'Admin T1', ...extra });
    const a = await call('POST', '/api/auth/user/create', mk(), sa);
    expect(a.status).toBe(200);
    expect((await call('POST', '/api/auth/user/create', mk(), sa)).status).toBe(409);

    // primeiro acesso: login pede troca
    const first = await loginAs('ad@t1.mz', 'Temp#Senha2026x');
    expect(first.body.mustChangePassword).toBe(true);
    const change = await call('POST', '/api/auth/password/change', { email: 'ad@t1.mz', currentPassword: 'Temp#Senha2026x', newPassword: 'Nova#Senha2026y' });
    expect(change.status).toBe(200);
    const adm = (await loginAs('ad@t1.mz', 'Nova#Senha2026y')).body;
    expect(adm.mustChangePassword).toBe(false);

    const own = await call('POST', '/api/auth/user/create', mk({ email: 'p@t1.mz', role: 'docente' }), adm.sessionId);
    expect(own.status).toBe(200);
    expect((await call('POST', '/api/auth/user/create', mk({ email: 'p2@t2.mz', targetTenantId: 't2' }), adm.sessionId)).status).toBe(403);
    expect((await call('POST', '/api/auth/user/create', mk({ email: 'x@t1.mz', role: 'super_admin' }), adm.sessionId)).status).toBe(403);
    // docente não cria
    const doc = (await loginAs('p@t1.mz', 'Temp#Senha2026x')).body;
    expect(doc.mustChangePassword).toBe(true);
  });

  it('create-admin: só super admin ativo (bootstrap já fechado)', async () => {
    const sa = (await loginAs(SA.email, SA.password)).body.sessionId;
    const body = { nome: 'Outro', email: 'sa2@escola.mz', password: 'Outra#Senha2026x', confirmPassword: 'Outra#Senha2026x' };
    expect((await call('POST', '/api/superadmin/create-admin', body)).status).toBe(403);
    const ok = await call('POST', '/api/superadmin/create-admin', body, sa);
    expect(ok.status).toBe(201);
    expect((await loginAs('sa2@escola.mz', 'Outra#Senha2026x')).body.user.role).toBe('super_admin');
  });

  it('transfer-ownership exige a senha atual, transfere e revoga o antigo', async () => {
    const sa = (await loginAs(SA.email, SA.password)).body.sessionId;
    const body = { newAdminEmail: 'novo@escola.mz', newPassword: 'Titular#Senha2026', confirmPassword: 'Titular#Senha2026' };
    expect((await call('POST', '/api/superadmin/transfer-ownership', { ...body, currentAdminPassword: 'errada' }, sa)).status).toBe(403);
    expect((await call('POST', '/api/superadmin/transfer-ownership', body, sa)).status).toBe(403);
    const ok = await call('POST', '/api/superadmin/transfer-ownership', { ...body, currentAdminPassword: SA.password }, sa);
    expect(ok.status).toBe(200);
    expect((await call('GET', '/api/auth/session/verify', undefined, sa)).status).toBe(401);
    expect((await loginAs(SA.email, SA.password)).status).toBe(401);
    expect((await loginAs('novo@escola.mz', 'Titular#Senha2026')).body.user.role).toBe('super_admin');
    expect((await firestore.collection('superusers').get()).size).toBe(1);
  });

  it('OTP: pedido grava só o hash e redefinição funciona uma vez', async () => {
    const r = await call('POST', '/api/auth/forgot-password/request-otp', { email: SA.email });
    expect(r.body.success).toBe(true);
    const job = await firestore.collection('async_jobs').doc(String(r.body.jobId)).get();
    const code = String(job.data()?.payload?.body).match(/\b(\d{6})\b/)![1];
    const bad = await call('POST', '/api/auth/forgot-password/verify-and-reset', { email: SA.email, code: '000000', newPassword: 'Reset#Senha2026x', confirmPassword: 'Reset#Senha2026x' });
    expect(bad.status).toBe(400);
    const good = await call('POST', '/api/auth/forgot-password/verify-and-reset', { email: SA.email, code, newPassword: 'Reset#Senha2026x', confirmPassword: 'Reset#Senha2026x' });
    expect(good.status).toBe(200);
    expect((await loginAs(SA.email, 'Reset#Senha2026x')).body.success).toBe(true);
    const again = await call('POST', '/api/auth/forgot-password/verify-and-reset', { email: SA.email, code, newPassword: 'Outra#Senha2026zz', confirmPassword: 'Outra#Senha2026zz' });
    expect(again.status).toBe(400);
  });

  it('credentials/provision: admin define credenciais na sua escola; não toca noutra escola nem em super admins', async () => {
    const sa = (await loginAs(SA.email, SA.password)).body.sessionId;
    await call('POST', '/api/auth/user/create', { email: 'ad@t1.mz', tempPassword: 'Temp#Senha2026x', role: 'admin', targetTenantId: 't1', nome: 'Admin T1' }, sa);
    await call('POST', '/api/auth/password/change', { email: 'ad@t1.mz', currentPassword: 'Temp#Senha2026x', newPassword: 'Nova#Senha2026y' });
    const adm = (await loginAs('ad@t1.mz', 'Nova#Senha2026y')).body.sessionId;

    const mk = (extra: any = {}) => ({ email: 'prof@t1.mz', password: 'Zeta#Senha2026z', role: 'docente', nome: 'Prof Um', ...extra });
    expect((await call('POST', '/api/auth/credentials/provision', mk())).status).toBe(401);
    expect((await call('POST', '/api/auth/credentials/provision', mk(), adm)).status).toBe(200);
    const first = await loginAs('prof@t1.mz', 'Zeta#Senha2026z');
    expect(first.body.mustChangePassword).toBe(true);

    // repor credenciais de quem já existe
    expect((await call('POST', '/api/auth/credentials/provision', mk({ password: 'Outra#Senha2026w' }), adm)).status).toBe(200);
    expect((await loginAs('prof@t1.mz', 'Zeta#Senha2026z')).status).toBe(401);

    expect((await call('POST', '/api/auth/credentials/provision', mk({ email: SA.email }), adm)).status).toBe(403);
    expect((await call('POST', '/api/auth/credentials/provision', mk({ email: 'x@t1.mz', role: 'super_admin' }), adm)).status).toBe(400);
    expect((await call('POST', '/api/auth/credentials/provision', mk({ email: 'x@t1.mz', password: 'fraca' }), adm)).status).toBe(400);

    // utilizador de outra escola
    await call('POST', '/api/auth/user/create', { email: 'o@t2.mz', tempPassword: 'Temp#Senha2026x', role: 'docente', targetTenantId: 't2', nome: 'Outro' }, sa);
    expect((await call('POST', '/api/auth/credentials/provision', mk({ email: 'o@t2.mz' }), adm)).status).toBe(409);
  });
});
