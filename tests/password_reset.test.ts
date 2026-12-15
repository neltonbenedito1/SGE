import { describe, it, expect, beforeEach } from 'vitest';
import { createSqliteD1 } from '../server/db/sqliteDriver';
import { setStoreDriver, firestore } from '../server/db/store';
import { requestPasswordReset, completePasswordReset, extractResetCode } from '../server/services/passwordReset';
import { authenticateServerUser, hashPasswordPBKDF2 } from '../server/security/authManager';

async function seedUser() {
  const salt = 'abcd';
  await firestore.collection('users').doc('u1').set({
    uid: 'u1', email: 'prof@escola.mz', nome: 'Prof', role: 'docente', tipo: 'docente',
    tenant_id: 't1', ativo: true, passwordHash: hashPasswordPBKDF2('Antiga#123', salt), salt,
  });
}

describe('reposição de palavra-passe (OTP local)', () => {
  beforeEach(() => setStoreDriver(createSqliteD1()));

  it('extrai o código de texto ou URL', () => {
    expect(extractResetCode(' 123456 ')).toBe('123456');
    expect(extractResetCode('https://x/y?code=654321&a=1')).toBe('654321');
  });

  it('rejeita e-mail desconhecido', async () => {
    const r = await requestPasswordReset('ninguem@escola.mz');
    expect(r.status).toBe(404);
  });

  it('OTP errado conta tentativas; correto redefine e é de uso único', async () => {
    await seedUser();
    const req = await requestPasswordReset('prof@escola.mz');
    expect(req.ok).toBe(true);
    const otpDoc = await firestore.collection('password_reset_otps').doc('prof@escola.mz').get();
    expect(otpDoc.exists).toBe(true);
    expect(JSON.stringify(otpDoc.data()).includes('"otp"')).toBe(false); // só hash

    const bad = await completePasswordReset({ email: 'prof@escola.mz', codeOrOtp: '000000', newPassword: 'Nova#Senha123', confirmPassword: 'Nova#Senha123' });
    expect(bad.ok).toBe(false);
    expect((await firestore.collection('password_reset_otps').doc('prof@escola.mz').get()).data()?.attempts).toBe(1);
  });

  it('fluxo completo: código do e-mail redefine a senha, login novo funciona, código não reutilizável', async () => {
    await seedUser();
    const req = await requestPasswordReset('prof@escola.mz');
    const job = await firestore.collection('async_jobs').doc(String(req.jobId)).get();
    const body = String(job.data()?.payload?.body || '');
    const code = (body.match(/\b(\d{6})\b/) || [])[1];
    expect(code?.length).toBe(6);

    const ok = await completePasswordReset({ email: 'prof@escola.mz', codeOrOtp: code!, newPassword: 'Nova#Senha123', confirmPassword: 'Nova#Senha123' });
    expect(ok.ok).toBe(true);
    expect(await authenticateServerUser('prof@escola.mz', 'Antiga#123')).toBe(null);
    const logged = await authenticateServerUser('prof@escola.mz', 'Nova#Senha123');
    expect(logged?.email).toBe('prof@escola.mz');

    const again = await completePasswordReset({ email: 'prof@escola.mz', codeOrOtp: code!, newPassword: 'Outra#Senha123', confirmPassword: 'Outra#Senha123' });
    expect(again.ok).toBe(false);
  });
});
