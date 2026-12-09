import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  extractFirebaseOobCode,
  translateIdentityToolkitResetError,
  completeFirebasePasswordReset,
} from '../server/services/firebasePasswordReset';
import { buildAuthHeaders } from '../src/lib/asyncJobsClient';
import worker from '../src/worker';

describe('Reposição de Palavra-Passe via Firebase & Tokens Mobile Automáticos', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('extractFirebaseOobCode', () => {
    it('extrai oobCode a partir de código direto, query string ou link completo do Firebase', () => {
      expect(extractFirebaseOobCode('  ABC_123_oobCode_xyz  ')).toBe('ABC_123_oobCode_xyz');
      expect(
        extractFirebaseOobCode(
          'https://sentinel-fef50.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=FIREBASE_OOB_9988&apiKey=test'
        )
      ).toBe('FIREBASE_OOB_9988');
      expect(extractFirebaseOobCode('?mode=resetPassword&oobCode=PARTIAL_CODE_77&lang=pt')).toBe('PARTIAL_CODE_77');
      expect(extractFirebaseOobCode('482910')).toBe('482910');
      expect(extractFirebaseOobCode('')).toBe('');
    });
  });

  describe('translateIdentityToolkitResetError', () => {
    it('traduz códigos de erro do Firebase Identity Toolkit para mensagens amigáveis em PT', () => {
      expect(translateIdentityToolkitResetError('EXPIRED_OOB_CODE')).toContain('expirou');
      expect(translateIdentityToolkitResetError('INVALID_OOB_CODE')).toContain('inválido');
      expect(translateIdentityToolkitResetError('TOO_MANY_ATTEMPTS_TRY_LATER')).toContain('Demasiadas solicitações');
      expect(translateIdentityToolkitResetError('USER_DISABLED')).toContain('suspensa ou desativada');
      expect(translateIdentityToolkitResetError('WEAK_PASSWORD : Password should be at least 6 characters')).toContain('requisitos mínimos');
      expect(translateIdentityToolkitResetError('EMAIL_NOT_FOUND')).toContain('Firebase Authentication');
      expect(translateIdentityToolkitResetError('INVALID_EMAIL')).toContain('e-mail inválido');
      expect(translateIdentityToolkitResetError('UNKNOWN_REASON')).toContain('Não foi possível concluir');
    });
  });

  describe('completeFirebasePasswordReset (Validação de Entrada)', () => {
    it('rejeita pedido sem código/palavra-passe, confirmação divergente ou senha fraca', async () => {
      const missing = await completeFirebasePasswordReset({
        email: 'docente@escola.mz',
        codeOrOtp: '',
        newPassword: 'Forte@2026SGE',
        confirmPassword: 'Forte@2026SGE',
      });
      expect(missing.ok).toBe(false);
      expect(missing.status).toBe(400);

      const mismatch = await completeFirebasePasswordReset({
        email: 'docente@escola.mz',
        codeOrOtp: 'FIREBASE_OOB_123',
        newPassword: 'Forte@2026SGE',
        confirmPassword: 'OutraSenha@2026',
      });
      expect(mismatch.ok).toBe(false);
      expect(mismatch.status).toBe(400);
      expect(mismatch.error).toContain('não coincide');

      const weak = await completeFirebasePasswordReset({
        email: 'docente@escola.mz',
        codeOrOtp: 'FIREBASE_OOB_123',
        newPassword: '123',
        confirmPassword: '123',
      });
      expect(weak.ok).toBe(false);
      expect(weak.status).toBe(400);
    });
  });

  describe('buildAuthHeaders (Sessão + CSRF)', () => {
    it('inclui x-session-id e x-csrf-token a partir do armazenamento do navegador', async () => {
      const storage = new Map<string, string>([
        ['sysedu_session_id', 'sess_test_12345'],
        ['sysedu_csrf_token', 'csrf_test_abcde'],
      ]);
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
        },
      });
      vi.stubGlobal('document', { cookie: '' });

      const headers = await buildAuthHeaders();
      expect(headers['Content-Type']).toBe('application/json');
      expect(headers['x-session-id']).toBe('sess_test_12345');
      expect(headers['x-csrf-token']).toBe('csrf_test_abcde');
    });

    it('faz fallback para cookie sysedu_csrf_token quando não está no localStorage', async () => {
      const storage = new Map<string, string>([['sysedu_session_id', 'sess_cookie_99']]);
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
        },
      });
      vi.stubGlobal('document', {
        cookie: 'other=1; sysedu_csrf_token=csrf_from_cookie_777; theme=dark',
      });

      const headers = await buildAuthHeaders();
      expect(headers['x-session-id']).toBe('sess_cookie_99');
      expect(headers['x-csrf-token']).toBe('csrf_from_cookie_777');
    });
  });

  describe('Cloudflare Worker Paridade (Mobile Login, Sessão, Sync e Reset Firebase)', () => {
    const emptyEnv = {
      ASSETS: { fetch: async () => new Response('Not Found', { status: 404 }) },
    };

    it('POST /api/mobile/auth/login rejeita credenciais vazias com HTTP 400', async () => {
      const req = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-app-platform': 'android' },
        body: JSON.stringify({ email: '', password: '' }),
      });
      const res = await worker.fetch(req, emptyEnv as any, {});
      expect(res.status).toBe(400);
      const data: any = await res.json();
      expect(data.ok).toBe(false);
    });

    it('POST /api/auth/session/create exige idToken válido do Firebase (HTTP 400/401)', async () => {
      const req = new Request('https://sge.neltonbenedito1.workers.dev/api/auth/session/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@escola.mz', role: 'admin' }),
      });
      const res = await worker.fetch(req, emptyEnv as any, {});
      expect(res.status).toBe(400);
    });

    it('POST /api/auth/forgot-password/request-otp rejeita e-mail inválido com HTTP 400', async () => {
      const req = new Request('https://sge.neltonbenedito1.workers.dev/api/auth/forgot-password/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'email-invalido' }),
      });
      const res = await worker.fetch(req, emptyEnv as any, {});
      expect(res.status).toBe(400);
    });

    it('GET /api/mobile/sync/delta e POST /api/mobile/sync/push exigem autenticação mobile', async () => {
      const deltaReq = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/sync/delta?collection=estudantes');
      const deltaRes = await worker.fetch(deltaReq, emptyEnv as any, {});
      expect(deltaRes.status).toBe(401);

      const pushReq = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operations: [] }),
      });
      const pushRes = await worker.fetch(pushReq, emptyEnv as any, {});
      expect(pushRes.status).toBe(401);
    });

    it('POST /api/mobile/auth/firebase-token retorna 400 sem token e 501 quando FIREBASE_SERVICE_ACCOUNT_JSON falta', async () => {
      const missingReq = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/auth/firebase-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const missingRes = await worker.fetch(missingReq, emptyEnv as any, {});
      expect(missingRes.status).toBe(400);

      const noSecretReq = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/auth/firebase-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-mobile-token': 'syse_0123456789abcdef.0123456789abcdef0123456789abcdef',
        },
        body: JSON.stringify({}),
      });
      const noSecretRes = await worker.fetch(noSecretReq, emptyEnv as any, {});
      expect(noSecretRes.status).toBe(501);
      const noSecretBody: any = await noSecretRes.json();
      expect(noSecretBody.code).toBe('firebase_not_configured');
    });

    it('POST /api/mobile/auth/firebase-token assina custom token RS256 com claims corretas quando token mobile e segredo sao validos', async () => {
      const { generateKeyPairSync, createHash, verify } = await import('crypto');
      const { privateKey, publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });

      const rawToken = 'syse_aabbccddeeff0011.2233445566778899aabbccddeeff00112233';
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(JSON.stringify({ access_token: 'mock_google_access_token', expires_in: 3600 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/user_access_tokens/aabbccddeeff0011')) {
          return new Response(
            JSON.stringify({
              name: 'projects/sentinel-fef50/databases/db/documents/user_access_tokens/aabbccddeeff0011',
              fields: {
                user_id: { stringValue: 'uid_docente_99' },
                tenant_id: { stringValue: 'tenant_escola_1' },
                role: { stringValue: 'docente' },
                escola_id: { stringValue: 'esc_1' },
                token_hash: { stringValue: tokenHash },
                ativo: { booleanValue: true },
                revoked: { booleanValue: false },
                expires_at: { stringValue: new Date(Date.now() + 86400_000).toISOString() },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('Not Found', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const envWithSa = {
        ...emptyEnv,
        FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
          project_id: 'sentinel-fef50',
          client_email: 'sge-mobile-token-signer@sentinel-fef50.iam.gserviceaccount.com',
          private_key: privateKey,
        }),
      };

      const req = new Request('https://sge.neltonbenedito1.workers.dev/api/mobile/auth/firebase-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-mobile-token': rawToken,
        },
        body: JSON.stringify({}),
      });

      const res = await worker.fetch(req, envWithSa as any, {});
      expect(res.status).toBe(200);
      const data: any = await res.json();
      expect(data.ok).toBe(true);
      expect(data.uid).toBe('uid_docente_99');
      expect(data.expiresIn).toBe(3600);
      expect(data.claims).toEqual({
        tenant_id: 'tenant_escola_1',
        role: 'docente',
        tipo: 'docente',
        mobile: true,
        escola_id: 'esc_1',
      });

      const parts = String(data.customToken).split('.');
      expect(parts).toHaveLength(3);
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
      expect(payload.iss).toBe('sge-mobile-token-signer@sentinel-fef50.iam.gserviceaccount.com');
      expect(payload.aud).toBe('https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit');
      expect(payload.uid).toBe('uid_docente_99');
      expect(payload.claims).toEqual(data.claims);

      const sigValid = verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0]}.${parts[1]}`),
        publicKey,
        Buffer.from(parts[2], 'base64url')
      );
      expect(sigValid).toBe(true);
    });
  });
});

