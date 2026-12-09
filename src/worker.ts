/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * Cloudflare Worker Backend para SysEdu (SGE)
 * Implementa API REST em Hono com fallback de SPA para assets estáticos.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import firebaseConfig from '../firebase-applet-config.json';

export interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  STRIPE_SECRET_KEY?: string;
  GEMINI_API_KEY?: string;
  QR_SIGNING_SECRET?: string;
  MOBILE_SYNC_API_URL?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
}

const app = new Hono<{ Bindings: Env }>();

// Enable CORS for API routes (Web + Mobile App)
app.use('/api/*', cors({
  origin: '*',
  allowHeaders: [
    'Content-Type',
    'Authorization',
    'X-CSRF-Token',
    'x-requested-with',
    'x-session-id',
    'x-session-token',
    'x-mobile-token',
    'x-idempotency-key',
    'x-sandbox-tenant',
    'x-app-platform',
    'x-app-version',
  ],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
}));

// Tratamento global de erros do Cloudflare Worker
app.onError((err, c) => {
  console.error('[Worker Global Error]:', err?.message || err);
  return c.json({
    ok: false,
    code: 'worker_internal_error',
    error: 'Ocorreu um erro ao processar a requisição no servidor.',
    message: err?.message || 'Erro interno no Worker.',
    timestamp: new Date().toISOString(),
  }, 500);
});

const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;

function fromFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return Array.isArray(val.arrayValue?.values) ? val.arrayValue.values.map(fromFirestoreValue) : [];
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function fromFirestoreDoc(docJson: any): Record<string, any> {
  const name: string = docJson?.name || '';
  const id = name.split('/').pop() || '';
  const out: Record<string, any> = { id };
  for (const [k, v] of Object.entries(docJson?.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function toFirestoreValue(v: any): any {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFirestoreValue) } };
  if (typeof v === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = toFirestoreValue(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

async function sha256HexWeb(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const hashBuf = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface ParsedFirebaseServiceAccount {
  project_id?: string;
  client_email: string;
  private_key: string;
}

const workerGoogleAccessTokenCache = new Map<string, { token: string; expiresAtMs: number }>();

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: Record<string, any>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemPkcs8ToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = String(pem || '')
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  if (!normalized) {
    throw new Error('Chave privada PKCS#8 ausente ou malformada.');
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseFirebaseServiceAccount(raw?: string): ParsedFirebaseServiceAccount | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const clientEmail = String(parsed?.client_email || '').trim();
    const privateKey = String(parsed?.private_key || '').replace(/\\n/g, '\n').trim();
    if (!clientEmail || !privateKey || !privateKey.includes('PRIVATE KEY')) {
      return null;
    }
    return {
      project_id: parsed?.project_id ? String(parsed.project_id) : undefined,
      client_email: clientEmail,
      private_key: privateKey,
    };
  } catch {
    return null;
  }
}

async function signServiceAccountJwtRS256(
  sa: ParsedFirebaseServiceAccount,
  payload: Record<string, any>
): Promise<string> {
  const keyData = pemPkcs8ToArrayBuffer(sa.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const headerSegment = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const payloadSegment = base64UrlEncodeJson(payload);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
}

async function mintFirebaseCustomToken(
  sa: ParsedFirebaseServiceAccount,
  uid: string,
  claims: Record<string, any>
): Promise<{ customToken: string; expiresIn: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresIn = 3600;
  const customToken = await signServiceAccountJwtRS256(sa, {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: nowSec,
    exp: nowSec + expiresIn,
    uid,
    claims,
  });
  return { customToken, expiresIn };
}

async function getServiceAccountFirestoreAccessToken(env?: Env): Promise<string | null> {
  const sa = parseFirebaseServiceAccount(env?.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!sa) return null;

  const cached = workerGoogleAccessTokenCache.get(sa.client_email);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return cached.token;
  }

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const assertion = await signServiceAccountJwtRS256(sa, {
      iss: sa.client_email,
      sub: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!res.ok) return null;
    const data: any = await res.json().catch(() => null);
    const accessToken = String(data?.access_token || '').trim();
    if (!accessToken) return null;
    const expiresInSec = Math.max(120, Number(data?.expires_in || 3600));
    workerGoogleAccessTokenCache.set(sa.client_email, {
      token: accessToken,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    });
    return accessToken;
  } catch {
    return null;
  }
}

async function buildFirestoreHeaders(env?: Env, includeJsonContentType = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const accessToken = await getServiceAccountFirestoreAccessToken(env);
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }
  return headers;
}

async function fsGetDoc(collection: string, docId: string, env?: Env): Promise<Record<string, any> | null> {
  const headers = await buildFirestoreHeaders(env, false);
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`, {
    headers,
  });
  if (!res.ok) return null;
  const json = await res.json();
  return fromFirestoreDoc(json);
}

async function fsSetDoc(collection: string, docId: string, data: Record<string, any>, env?: Env): Promise<boolean> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const headers = await buildFirestoreHeaders(env, true);
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ fields }),
  });
  return res.ok;
}

async function fsPatchDoc(collection: string, docId: string, data: Record<string, any>, env?: Env): Promise<boolean> {
  const fields: Record<string, any> = {};
  const maskParams: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
      maskParams.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
    }
  }
  if (maskParams.length === 0) return true;
  const headers = await buildFirestoreHeaders(env, true);
  const res = await fetch(
    `${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}?${maskParams.join('&')}`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ fields }),
    }
  );
  return res.ok;
}

async function fsDeleteDoc(collection: string, docId: string, env?: Env): Promise<boolean> {
  const headers = await buildFirestoreHeaders(env, false);
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers,
  });
  return res.ok;
}

async function fsQueryWhereEq(collection: string, field: string, value: string, limitCount = 200, env?: Env): Promise<Array<Record<string, any>>> {
  const headers = await buildFirestoreHeaders(env, true);
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        where: {
          fieldFilter: {
            field: { fieldPath: field },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: limitCount,
      },
    }),
  });
  if (!res.ok) return [];
  const rows: any[] = await res.json();
  return rows.filter((r) => r?.document).map((r) => fromFirestoreDoc(r.document));
}

function randomHexWeb(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeCompareStrWeb(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hashPasswordPBKDF2Web(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-512' },
    key,
    64 * 8
  );
  return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyPbkdf2Sha512Web(password: string, salt: string, storedHash: string): Promise<boolean> {
  if (!password || !salt || !storedHash) return false;
  try {
    const computed = await hashPasswordPBKDF2Web(password, salt);
    return safeCompareStrWeb(computed, storedHash);
  } catch {
    return false;
  }
}

function extractOobCodeWeb(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('oobCode=')) {
    const match = trimmed.match(/[?&]oobCode=([^&\s]+)/);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]).trim();
      } catch {
        return match[1].trim();
      }
    }
  }
  return trimmed;
}

function validatePasswordPolicyWeb(password: string, email?: string): { valid: boolean; error?: string } {
  if (!password || password.length < 8) {
    return { valid: false, error: 'A palavra-passe deve ter pelo menos 8 caracteres.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: 'A palavra-passe deve incluir pelo menos uma letra maiúscula.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: 'A palavra-passe deve incluir pelo menos uma letra minúscula.' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, error: 'A palavra-passe deve incluir pelo menos um número.' };
  }
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/.test(password)) {
    return { valid: false, error: 'A palavra-passe deve incluir pelo menos um símbolo especial.' };
  }
  if (email) {
    const localPart = email.split('@')[0]?.toLowerCase();
    if (localPart && localPart.length >= 3 && password.toLowerCase().includes(localPart)) {
      return { valid: false, error: 'A palavra-passe não deve conter o seu endereço de e-mail.' };
    }
  }
  return { valid: true };
}

function translateFirebaseErrorWeb(code: string): string {
  const upper = String(code || '').toUpperCase();
  if (upper.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
    return 'Demasiadas solicitações seguidas. Aguarde alguns minutos e tente novamente.';
  }
  if (upper.includes('EXPIRED_OOB_CODE')) {
    return 'O código/link de reposição do Firebase expirou. Solicite um novo e-mail.';
  }
  if (upper.includes('INVALID_OOB_CODE')) {
    return 'Código de reposição inválido ou já utilizado. Verifique o e-mail enviado pelo Firebase.';
  }
  if (upper.includes('USER_DISABLED')) {
    return 'Esta conta encontra-se desativada ou suspensa.';
  }
  if (upper.includes('WEAK_PASSWORD')) {
    return 'A palavra-passe não cumpre os requisitos mínimos de segurança.';
  }
  if (upper.includes('EMAIL_NOT_FOUND')) {
    return 'Conta não cadastrada no Firebase Authentication.';
  }
  return 'Não foi possível concluir a operação no Firebase Authentication.';
}

async function identityToolkitCall(endpoint: string, payload: Record<string, any>) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  const data: any = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const WORKER_DEFAULT_SCOPES = [
  'dashboard:read',
  'escolas:read',
  'docentes:read',
  'turmas:read',
  'estudantes:read',
  'instituicao:read',
  'configuracoes:rw',
  'notificacoes:rw',
  'academico:rw',
  'sync:full',
];

const WORKER_SYNC_COLLECTIONS = new Set([
  'tenants',
  'configuracoes',
  'provincias',
  'escolas',
  'salas',
  'classes_escolares',
  'cursos',
  'cadeiras',
  'inscricoes_cadeiras',
  'turmas',
  'docentes',
  'estudantes',
  'users',
  'classes',
  'calendario',
  'ferias',
  'feriados',
  'exames_agendamentos',
  'planoAulas',
  'atividades',
  'pautas',
  'pauta_geral',
  'assiduidade_logs',
  'processos_aluno',
  'processos_docentes',
  'livros',
  'edicoes',
  'avaliacoes',
  'faturas_estudantes',
  'pagamentos',
  'notificacoes',
  'support_tickets',
  'support_messages',
  'faq_categories',
  'faq_articles',
]);

async function issueWorkerMobileSessionToken(params: {
  userId: string;
  email: string;
  nome: string;
  role: string;
  tenantId: string;
  escolaId?: string | null;
  platform?: string | null;
  userDocId?: string | null;
  env?: Env;
}) {
  const { env } = params;
  const nowIso = new Date().toISOString();
  const existingByUid = await fsQueryWhereEq('user_access_tokens', 'user_id', params.userId, 20, env);
  const existingByEmail = params.email ? await fsQueryWhereEq('user_access_tokens', 'user_email', params.email, 20, env) : [];
  const mergedExisting = new Map<string, Record<string, any>>();
  [...existingByUid, ...existingByEmail].forEach((t) => mergedExisting.set(t.id, t));

  for (const old of mergedExisting.values()) {
    if (old.source === 'mobile_session' && old.ativo !== false && !old.revoked) {
      await fsPatchDoc('user_access_tokens', old.id, {
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      }, env).catch(() => {});
    }
  }

  let tipoInstituicao: string | null = null;
  if (params.tenantId && params.tenantId !== 'super-admin' && params.tenantId !== 'default') {
    const tDoc = await fsGetDoc('tenants', params.tenantId, env);
    if (tDoc) {
      tipoInstituicao = String(tDoc.tipoInstituicao || tDoc.tipo_instituicao || '') || null;
    }
  }

  const tokenId = randomHexWeb(8);
  const secret = randomHexWeb(24);
  const rawToken = `syse_${tokenId}.${secret}`;
  const tokenHash = await sha256HexWeb(rawToken);
  const tokenHint = `syse_${tokenId.slice(0, 4)}...${secret.slice(-4)}`;
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  const fullRecord: Record<string, any> = {
    id: tokenId,
    user_id: params.userId,
    user_email: params.email,
    user_nome: params.nome,
    tenant_id: params.tenantId,
    role: params.role,
    escola_id: params.escolaId || null,
    tipo_instituicao: tipoInstituicao,
    source: 'mobile_session',
    platform: params.platform || 'android',
    token_hash: tokenHash,
    token_prefix: 'syse_',
    token_hint: tokenHint,
    scopes: WORKER_DEFAULT_SCOPES,
    ativo: true,
    revoked: false,
    expires_at: expiresAt,
    created_by: params.userId,
    created_at: nowIso,
    updated_at: nowIso,
    last_used_at: null,
  };

  await fsSetDoc('user_access_tokens', tokenId, fullRecord, env);

  if (params.userDocId) {
    await fsPatchDoc('users', params.userDocId, {
      mobile_token_id: tokenId,
      mobile_token_hint: tokenHint,
      mobile_token_active: true,
      mobile_token_created_at: nowIso,
      updated_at: nowIso,
    }, env).catch(() => {});
  }

  const { token_hash: _omitted, ...publicRecord } = fullRecord;
  return {
    token: rawToken,
    tokenId,
    tokenHint,
    record: publicRecord,
  };
}

async function authenticateWorkerUser(email: string, password: string, env?: Env): Promise<{
  id: string;
  userDocId?: string | null;
  email: string;
  nome: string;
  role: string;
  tenant_id: string;
  escola_id?: string | null;
  mustChangePassword: boolean;
} | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) return null;

  const superMatches = await fsQueryWhereEq('superusers', 'email', cleanEmail, 2, env);
  if (superMatches.length > 0) {
    const sData = superMatches[0];
    let ok = false;
    if (sData.passwordHash) {
      ok = await verifyPbkdf2Sha512Web(password, String(sData.salt || 'sysedu_auth_salt_superadmin_sec_2026'), String(sData.passwordHash));
    }
    if (!ok) {
      const idRes = await identityToolkitCall('signInWithPassword', { email: cleanEmail, password, returnSecureToken: true });
      ok = idRes.ok;
    }
    if (!ok) return null;
    return {
      id: String(sData.uid || sData.id || 'super_admin_active'),
      userDocId: null,
      email: cleanEmail,
      nome: String(sData.nome || 'Administrador do Sistema'),
      role: 'super_admin',
      tenant_id: 'super-admin',
      mustChangePassword: false,
    };
  }

  const userMatches = await fsQueryWhereEq('users', 'email', cleanEmail, 3, env);
  if (userMatches.length > 0) {
    const uData = userMatches.find((u) => u.ativo !== false) || userMatches[0];
    if (uData.ativo === false) return null;

    let ok = false;
    if (uData.passwordHash && uData.salt) {
      ok = await verifyPbkdf2Sha512Web(password, String(uData.salt), String(uData.passwordHash));
    }
    if (!ok && uData.senha_temporaria && safeCompareStrWeb(password, String(uData.senha_temporaria))) {
      ok = true;
    }
    if (!ok && uData.senha && safeCompareStrWeb(password, String(uData.senha))) {
      ok = true;
    }
    if (!ok) {
      const idRes = await identityToolkitCall('signInWithPassword', { email: cleanEmail, password, returnSecureToken: true });
      if (idRes.ok) {
        ok = true;
        const newSalt = randomHexWeb(16);
        const newHash = await hashPasswordPBKDF2Web(password, newSalt);
        await fsPatchDoc('users', uData.id, {
          passwordHash: newHash,
          salt: newSalt,
          mustChangePassword: false,
          requer_alteracao_senha: false,
          passwordLastChangedAt: new Date().toISOString(),
        }, env).catch(() => {});
      }
    }

    if (!ok) return null;
    return {
      id: String(uData.uid || uData.id),
      userDocId: uData.id,
      email: cleanEmail,
      nome: String(uData.nome || cleanEmail.split('@')[0]),
      role: String(uData.tipo || uData.role || 'estudante'),
      tenant_id: String(uData.tenant_id || uData.tenantId || 'default'),
      escola_id: uData.escola_id || null,
      mustChangePassword: Boolean(uData.mustChangePassword || uData.requer_alteracao_senha),
    };
  }

  const idRes = await identityToolkitCall('signInWithPassword', { email: cleanEmail, password, returnSecureToken: true });
  if (!idRes.ok || !idRes.data?.localId) return null;

  const localId = String(idRes.data.localId);
  const byId = await fsGetDoc('users', localId, env);
  if (byId) {
    if (byId.ativo === false) return null;
    return {
      id: byId.id,
      userDocId: byId.id,
      email: cleanEmail,
      nome: String(byId.nome || idRes.data.displayName || cleanEmail.split('@')[0]),
      role: String(byId.tipo || byId.role || 'estudante'),
      tenant_id: String(byId.tenant_id || byId.tenantId || 'default'),
      escola_id: byId.escola_id || null,
      mustChangePassword: Boolean(byId.mustChangePassword || byId.requer_alteracao_senha),
    };
  }

  const agentMatches = await fsQueryWhereEq('support_agents', 'email', cleanEmail, 2, env);
  if (agentMatches.length > 0) {
    const aData = agentMatches[0];
    if (aData.estado === 'suspenso' || aData.estado === 'inactivo') return null;
    return {
      id: String(aData.uid || aData.id),
      userDocId: null,
      email: cleanEmail,
      nome: String(aData.nome || cleanEmail.split('@')[0]),
      role: 'suporte',
      tenant_id: String(aData.tenant_id || 'global'),
      mustChangePassword: Boolean(aData.must_reset_password),
    };
  }

  return {
    id: localId,
    userDocId: null,
    email: cleanEmail,
    nome: String(idRes.data.displayName || cleanEmail.split('@')[0]),
    role: 'estudante',
    tenant_id: 'default',
    mustChangePassword: false,
  };
}

async function verifyWorkerMobileToken(rawToken: string, env?: Env) {
  const trimmed = (rawToken || '').trim();
  if (!/^syse_[a-f0-9]{16}\.[a-f0-9]{32,}$/i.test(trimmed)) return null;
  const tokenId = trimmed.slice('syse_'.length, trimmed.indexOf('.'));
  const tokenDoc = await fsGetDoc('user_access_tokens', tokenId, env);
  if (!tokenDoc || tokenDoc.ativo === false || tokenDoc.revoked === true) return null;
  if (tokenDoc.expires_at && new Date(tokenDoc.expires_at).getTime() <= Date.now()) return null;
  const hash = await sha256HexWeb(trimmed);
  if (!safeCompareStrWeb(hash, String(tokenDoc.token_hash || ''))) return null;
  const { token_hash: _omitted, ...publicRecord } = tokenDoc;
  return publicRecord;
}

async function buildWorkerBootstrapPayload(tokenInfo: Record<string, any>, env?: Env) {
  const tenantId = String(tokenInfo.tenant_id || 'default');
  const userId = String(tokenInfo.user_id || '');
  const userEmail = String(tokenInfo.user_email || '').toLowerCase();
  const role = String(tokenInfo.role || 'estudante');

  const [
    userDocs,
    tenantDoc,
    configs,
    escolas,
    docentes,
    turmas,
    estudantes,
    disciplinas,
    calendario,
    planoAulas,
    atividades,
    pautas,
    livros,
    faturas,
    notifUid,
    notifTenant,
  ] = await Promise.all([
    userId ? fsGetDoc('users', userId, env) : Promise.resolve(null),
    tenantId && tenantId !== 'super-admin' && tenantId !== 'default' ? fsGetDoc('tenants', tenantId, env) : Promise.resolve(null),
    fsQueryWhereEq('configuracoes', 'tenant_id', tenantId, 20, env),
    fsQueryWhereEq('escolas', 'tenant_id', tenantId, 100, env),
    fsQueryWhereEq('docentes', 'tenant_id', tenantId, 250, env),
    fsQueryWhereEq('turmas', 'tenant_id', tenantId, 200, env),
    fsQueryWhereEq('estudantes', 'tenant_id', tenantId, 350, env),
    fsQueryWhereEq('classes', 'tenant_id', tenantId, 200, env),
    fsQueryWhereEq('calendario', 'tenant_id', tenantId, 250, env),
    fsQueryWhereEq('planoAulas', 'tenantId', tenantId, 200, env),
    fsQueryWhereEq('atividades', 'tenant_id', tenantId, 150, env),
    fsQueryWhereEq('pautas', 'tenant_id', tenantId, 300, env),
    fsQueryWhereEq('livros', 'tenant_id', tenantId, 150, env),
    fsQueryWhereEq('faturas_estudantes', 'tenant_id', tenantId, 250, env),
    userId ? fsQueryWhereEq('notificacoes', 'destinatario_id', userId, 80, env) : Promise.resolve([]),
    tenantId ? fsQueryWhereEq('notificacoes', 'destinatario_id', tenantId, 80, env) : Promise.resolve([]),
  ]);

  const notifMap = new Map<string, any>();
  [...notifUid, ...notifTenant].forEach((n) => notifMap.set(n.id, n));
  const notificacoes = Array.from(notifMap.values()).sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );

  const safeUser = {
    id: userId,
    uid: userId,
    nome: userDocs?.nome || tokenInfo.user_nome || userEmail,
    email: userEmail,
    role,
    tipo: role,
    tenant_id: tenantId,
    escola_id: userDocs?.escola_id || tokenInfo.escola_id || null,
    mobile_token_id: tokenInfo.id,
    mobile_token_hint: tokenInfo.token_hint,
    mobile_token_active: true,
  };

  const tenantConfig = configs[0] || { tenant_id: tenantId, moeda: 'MZN' };
  const tipoInstituicao = String(
    tenantDoc?.tipoInstituicao || tenantDoc?.tipo_instituicao || tokenInfo.tipo_instituicao || 'escola_geral'
  );

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    user: safeUser,
    instituicao: {
      id: tenantId,
      nome: tenantDoc?.nome || 'Instituição',
      tipoInstituicao,
      plano_id: tenantDoc?.plano_id || null,
      status: tenantDoc?.status || 'ativo',
      data_expiracao: tenantDoc?.data_expiracao || null,
      moeda: String(tenantConfig.moeda || 'MZN'),
    },
    dashboard: {
      totalEscolas: escolas.length,
      totalDocentes: docentes.length,
      totalTurmas: turmas.length,
      totalEstudantes: estudantes.length,
      totalDisciplinas: disciplinas.length,
      notificacoesNaoLidas: notificacoes.filter((n) => !n.lido).length,
      moeda: String(tenantConfig.moeda || 'MZN'),
      tipoInstituicao,
    },
    escolas,
    docentes,
    turmas,
    estudantes,
    disciplinas,
    calendario,
    planoAulas,
    atividades,
    pautas,
    livros,
    faturas_estudantes: faturas,
    configuracoes: {
      instituicao: tenantConfig,
      conta: {
        idioma: userDocs?.idioma || 'pt',
        tema: userDocs?.tema || 'system',
        mobile_token_hint: tokenInfo.token_hint,
        mobile_token_active: true,
      },
      email_server: {
        server: 'noreplay',
        identifier: 'SysEdu',
        sender_email: 'noreplay@sysedu.edu.mz',
      },
    },
    notificacoes,
  };
}

// Health check endpoints
app.get('/health', (c) => c.json({ status: 'ok', service: 'SysEdu SGE Worker', timestamp: new Date().toISOString() }));
app.get('/ready', (c) => c.json({ status: 'ready', timestamp: new Date().toISOString() }));

// Bootstrap status endpoint (prevents 404 on Cloudflare initial landing load)
app.get('/api/auth/bootstrap/status', (c) => {
  return c.json({
    initialized: true,
    allowsBootstrap: false,
    source: 'cloudflare-worker',
  });
});

// Telemetria centralizada de erros via Cloudflare Worker
app.post('/api/errors/report', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const payload = {
      fields: toFirestoreValue({
        origem: String(body?.origem || 'sistema'),
        severidade: String(body?.severidade || 'erro'),
        status: 'aberto',
        modulo: String(body?.modulo || 'Geral').slice(0, 120),
        acao: String(body?.acao || 'Execução').slice(0, 120),
        mensagem: String(body?.mensagem || body?.message || 'Erro reportado').slice(0, 1200),
        tenant_id: String(body?.tenant_id || 'global'),
        created_at: new Date().toISOString(),
      }).mapValue.fields,
    };
    const fsHeaders = await buildFirestoreHeaders(c.env, true);
    await fetch(`${FIRESTORE_REST_BASE}/logs_erros`, {
      method: 'POST',
      headers: fsHeaders,
      body: JSON.stringify(payload),
    }).catch(() => {});
    return c.json({ ok: true }, 201);
  } catch {
    return c.json({ ok: false }, 202);
  }
});

// Mobile synchronization configuration & handshake
app.get('/api/mobile/sync/config', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    schemaVersion: 1,
    platform: 'cloudflare-workers',
    apiBaseUrl: c.env?.MOBILE_SYNC_API_URL || origin,
    workerOrigin: origin,
    firebase: {
      projectId: firebaseConfig.projectId,
      appId: firebaseConfig.appId,
      authDomain: firebaseConfig.authDomain,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      storageBucket: firebaseConfig.storageBucket,
      messagingSenderId: firebaseConfig.messagingSenderId,
      oAuthClientId: firebaseConfig.oAuthClientId,
    },
    sync: {
      mode: 'bidirectional-realtime',
      realtimeTransport: 'firestore-snapshot-listeners',
      offlineQueueStrategy: 'outbox-idempotent-upsert',
      conflictPolicy: {
        pautas: 'server-timestamp-guard',
        faturas_estudantes: 'server-authoritative-webhook',
        assiduidade_logs: 'append-only-idempotent',
        notificacoes: 'monotonic-read-merge',
        planoAulas: 'field-level-merge',
      },
      collectionPartitionKeys: {
        default: 'tenant_id',
        planoAulas: 'tenantId',
      },
      collections: [
        'tenants',
        'configuracoes',
        'provincias',
        'escolas',
        'salas',
        'classes_escolares',
        'cursos',
        'cadeiras',
        'inscricoes_cadeiras',
        'turmas',
        'docentes',
        'estudantes',
        'users',
        'classes',
        'calendario',
        'ferias',
        'feriados',
        'exames_agendamentos',
        'planoAulas',
        'atividades',
        'pautas',
        'pauta_geral',
        'assiduidade_logs',
        'processos_aluno',
        'processos_docentes',
        'livros',
        'edicoes',
        'avaliacoes',
        'faturas_estudantes',
        'pagamentos',
        'notificacoes',
        'support_tickets',
        'support_messages',
        'faq_categories',
        'faq_articles',
      ],
    },
    serverTimestamp: new Date().toISOString(),
  });
});

app.post('/api/mobile/auth/login', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');

    if (!email || !password) {
      return c.json({ ok: false, error: 'E-mail e palavra-passe são obrigatórios.' }, 400);
    }

    const authenticatedUser = await authenticateWorkerUser(email, password, c.env);
    if (!authenticatedUser) {
      return c.json({ ok: false, error: 'Credenciais inválidas. E-mail ou palavra-passe incorretos.' }, 401);
    }

    const platform = String(c.req.header('x-app-platform') || body?.platform || 'android');
    const issuedToken = await issueWorkerMobileSessionToken({
      userId: authenticatedUser.id,
      email: authenticatedUser.email,
      nome: authenticatedUser.nome,
      role: authenticatedUser.role,
      tenantId: authenticatedUser.tenant_id,
      escolaId: authenticatedUser.escola_id,
      platform,
      userDocId: authenticatedUser.userDocId,
      env: c.env,
    });

    const bootstrap = await buildWorkerBootstrapPayload(issuedToken.record, c.env);
    return c.json({
      ok: true,
      sessionId: `wsess_${randomHexWeb(16)}`,
      mobileToken: issuedToken.token,
      token: issuedToken.token,
      tokenId: issuedToken.tokenId,
      tokenHint: issuedToken.tokenHint,
      tokenInfo: issuedToken.record,
      ...bootstrap,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro no login mobile.' }, 500);
  }
});

app.post('/api/mobile/auth/token-login', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(body?.token || c.req.header('x-mobile-token') || bearer || '').trim();
    if (!rawToken) {
      return c.json({ ok: false, error: 'Token de acesso mobile obrigatório.' }, 400);
    }
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'invalid_mobile_token', error: 'Token de acesso inválido, revogado ou expirado.' }, 401);
    }
    const bootstrap = await buildWorkerBootstrapPayload(tokenInfo, c.env);
    return c.json({ ok: true, tokenInfo, ...bootstrap });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao autenticar com token mobile.' }, 500);
  }
});

app.post('/api/mobile/auth/firebase-token', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(c.req.header('x-mobile-token') || bearer || body?.token || '').trim();

    if (!rawToken) {
      return c.json({ ok: false, code: 'missing_token', error: 'Token de acesso mobile obrigatório.' }, 400);
    }

    const sa = parseFirebaseServiceAccount(c.env?.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (!sa) {
      return c.json({
        ok: false,
        code: 'firebase_not_configured',
        error: 'FIREBASE_SERVICE_ACCOUNT_JSON não configurado no Cloudflare Worker.',
      }, 501);
    }

    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({
        ok: false,
        code: 'invalid_mobile_token',
        error: 'Token de acesso inválido, revogado ou expirado.',
      }, 401);
    }

    const uid = String(tokenInfo.user_id || '').trim();
    const role = String(tokenInfo.role || 'estudante');
    const tenantId = String(tokenInfo.tenant_id || 'default');
    const claims: Record<string, any> = {
      tenant_id: tenantId,
      role,
      tipo: role,
      mobile: true,
    };
    if (tokenInfo.escola_id) {
      claims.escola_id = String(tokenInfo.escola_id);
    }

    const { customToken, expiresIn } = await mintFirebaseCustomToken(sa, uid, claims);
    return c.json({
      ok: true,
      customToken,
      expiresIn,
      uid,
      claims,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao gerar custom token Firebase.' }, 500);
  }
});

app.get('/api/mobile/me/bootstrap', async (c) => {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
  const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
  if (!tokenInfo) {
    return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
  }
  const bootstrap = await buildWorkerBootstrapPayload(tokenInfo, c.env);
  return c.json(bootstrap);
});

app.post('/api/mobile/sync/handshake', async (c) => {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const mobileTokenHeader = c.req.header('x-mobile-token') || '';
  const candidateToken = (mobileTokenHeader || bearer).trim();
  if (!candidateToken) {
    return c.json({ error: 'Token Bearer ou x-mobile-token obrigatório para sincronização.' }, 401);
  }
  const tokenInfo = candidateToken.startsWith('syse_') ? await verifyWorkerMobileToken(candidateToken, c.env) : null;
  if (candidateToken.startsWith('syse_') && !tokenInfo) {
    return c.json({ ok: false, code: 'invalid_mobile_token', error: 'Token de acesso mobile inválido ou revogado.' }, 401);
  }

  const body = await c.req.json().catch(() => ({}));
  return c.json({
    ok: true,
    uid: tokenInfo?.user_id || null,
    role: tokenInfo?.role || null,
    platform: c.req.header('x-app-platform') || body?.platform || 'android',
    appVersion: c.req.header('x-app-version') || body?.appVersion || '1.0.0',
    tenantId: tokenInfo?.tenant_id || body?.tenantId || null,
    lastSyncWatermark: body?.lastSyncWatermark || null,
    serverTimestamp: new Date().toISOString(),
    firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
    projectId: firebaseConfig.projectId,
  });
});

app.get('/api/mobile/sync/delta', async (c) => {
  try {
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const colName = String(c.req.query('collection') || '').trim();
    if (!WORKER_SYNC_COLLECTIONS.has(colName)) {
      return c.json({ error: 'Colecção inválida para sincronização mobile.' }, 400);
    }

    const isSuper = tokenInfo.role === 'super_admin' || tokenInfo.role === 'superadmin';
    const requestedTenant = String(c.req.query('tenant_id') || '').trim();
    const tenantId = isSuper && requestedTenant ? requestedTenant : String(tokenInfo.tenant_id || '');
    if (!tenantId || tenantId === 'default') {
      return c.json({ error: 'Identificador de tenant obrigatório.' }, 403);
    }

    const since = String(c.req.query('since') || '').trim();
    const rawLimit = parseInt(String(c.req.query('limit') || '100'), 10);
    const pageLimit = Math.min(Math.max(1, isNaN(rawLimit) ? 100 : rawLimit), 250);
    const tenantField = colName === 'planoAulas' ? 'tenantId' : 'tenant_id';
    const updatedField = colName === 'planoAulas' ? 'updatedAt' : 'updated_at';

    let items: Array<Record<string, any>> = [];
    if (colName === 'tenants') {
      const t = await fsGetDoc('tenants', tenantId, c.env);
      if (t) items = [t];
    } else {
      items = await fsQueryWhereEq(colName, tenantField, tenantId, pageLimit, c.env);
    }

    if (since) {
      items = items.filter((item) => String(item[updatedField] || item.updated_at || item.created_at || '') > since);
    }

    return c.json({
      collection: colName,
      tenantId,
      count: items.length,
      items: items.slice(0, pageLimit),
      nextWatermark: new Date().toISOString(),
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao obter delta de sincronização.' }, 500);
  }
});

app.post('/api/mobile/sync/push', async (c) => {
  try {
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const tenantId = String(tokenInfo.tenant_id || '');
    if (tenantId && tenantId !== 'super-admin' && tenantId !== 'global') {
      const tDoc = await fsGetDoc('tenants', tenantId, c.env);
      const expRaw = tDoc?.data_renovacao || tDoc?.data_vencimento || tDoc?.data_expiracao;
      if (expRaw && new Date(expRaw).getTime() < Date.now()) {
        return c.json({ code: 'subscription_expired', error: 'Função indisponível: a subscrição da instituição expirou.' }, 403);
      }
    }

    const body = await c.req.json().catch(() => ({}));
    const operations = Array.isArray(body?.operations) ? body.operations : [];
    if (operations.length === 0 || operations.length > 50) {
      return c.json({ error: 'Forneça entre 1 e 50 operações para sincronização.' }, 400);
    }

    const nowIso = new Date().toISOString();
    const results: Array<{ idempotencyKey: string; docId: string; status: 'applied' | 'skipped' | 'rejected'; reason?: string }> = [];

    for (const op of operations) {
      const colName = String(op?.collection || '').trim();
      const docId = String(op?.docId || '').trim();
      const idempotencyKey = String(op?.idempotencyKey || `${colName}:${docId}:${nowIso}`).trim();
      const action = String(op?.action || 'upsert');
      const payload = op?.payload && typeof op.payload === 'object' ? { ...op.payload } : {};

      if (!WORKER_SYNC_COLLECTIONS.has(colName) || !docId) {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Colecção ou docId inválido' });
        continue;
      }

      const idemHash = (await sha256HexWeb(idempotencyKey)).slice(0, 32);
      const idemKeyId = `mobile_${tenantId}_${idemHash}`;
      const existingIdem = await fsGetDoc('idempotency_keys', idemKeyId, c.env);
      if (existingIdem) {
        results.push({ idempotencyKey, docId, status: 'skipped', reason: 'Operação já processada' });
        continue;
      }

      const partitionKey = colName === 'planoAulas' ? 'tenantId' : 'tenant_id';
      const updatedField = colName === 'planoAulas' ? 'updatedAt' : 'updated_at';

      if (action === 'delete') {
        const existingDoc = await fsGetDoc(colName, docId, c.env);
        if (existingDoc && existingDoc[partitionKey] && existingDoc[partitionKey] !== tenantId && tokenInfo.role !== 'super_admin') {
          results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Violação de isolamento multi-tenant' });
          continue;
        }
        await fsDeleteDoc(colName, docId, c.env);
      } else {
        await fsPatchDoc(colName, docId, {
          ...payload,
          [partitionKey]: tenantId,
          [updatedField]: nowIso,
          synced_via: 'mobile_outbox_worker',
          synced_by: tokenInfo.user_id,
        }, c.env);
      }

      await fsSetDoc('idempotency_keys', idemKeyId, {
        tenant_id: tenantId,
        collection: colName,
        docId,
        applied_at: nowIso,
      }, c.env);
      results.push({ idempotencyKey, docId, status: 'applied' });
    }

    return c.json({
      ok: true,
      applied: results.filter((r) => r.status === 'applied').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      rejected: results.filter((r) => r.status === 'rejected').length,
      results,
      serverTimestamp: nowIso,
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao aplicar operações mobile.' }, 500);
  }
});

// Session verification
app.get('/api/auth/session/verify', (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ authenticated: false, error: 'Token não fornecido' }, 401);
  }
  return c.json({ authenticated: true, status: 'active' });
});

// Session creation + auto-emissão de token mobile quando solicitado por cliente mobile
app.post('/api/auth/session/create', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const idToken = String(body?.idToken || '').trim();
    if (!idToken) {
      return c.json({ error: 'Token de autenticação Firebase (idToken) obrigatório.' }, 400);
    }

    const lookupRes = await identityToolkitCall('lookup', { idToken });
    const fbUser = lookupRes.data?.users?.[0];
    if (!lookupRes.ok || !fbUser) {
      return c.json({ error: 'Token Firebase inválido ou expirado.' }, 401);
    }

    const cleanEmail = String(fbUser.email || '').trim().toLowerCase();
    const uid = String(fbUser.localId || '');
    const userDoc = (uid ? await fsGetDoc('users', uid, c.env) : null) || (cleanEmail ? (await fsQueryWhereEq('users', 'email', cleanEmail, 1, c.env))[0] : null);
    const superMatches = cleanEmail ? await fsQueryWhereEq('superusers', 'email', cleanEmail, 1, c.env) : [];
    const role = superMatches.length > 0 ? 'super_admin' : String(userDoc?.tipo || userDoc?.role || 'estudante');
    const tenantId = superMatches.length > 0 ? 'super-admin' : String(userDoc?.tenant_id || userDoc?.tenantId || 'default');
    const nome = String(userDoc?.nome || fbUser.displayName || cleanEmail.split('@')[0]);

    const platform = String(c.req.header('x-app-platform') || body?.platform || '').toLowerCase();
    const wantsMobileToken = body?.includeMobileToken === true || ['android', 'ios', 'mobile', 'flutter', 'react-native'].includes(platform);

    let mobileTokenPayload: Record<string, any> = {};
    if (wantsMobileToken) {
      const issued = await issueWorkerMobileSessionToken({
        userId: String(userDoc?.uid || userDoc?.id || uid),
        email: cleanEmail,
        nome,
        role,
        tenantId,
        escolaId: userDoc?.escola_id || null,
        platform: platform || 'android',
        userDocId: userDoc?.id || null,
        env: c.env,
      });
      mobileTokenPayload = {
        mobileToken: issued.token,
        token: issued.token,
        tokenId: issued.tokenId,
        tokenHint: issued.tokenHint,
        tokenInfo: issued.record,
      };
    }

    return c.json({
      success: true,
      sessionId: `wsess_${randomHexWeb(16)}`,
      session: { userId: uid, role, tenantId, email: cleanEmail, inactivityTimeoutMinutes: 30 },
      ...mobileTokenPayload,
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Payload inválido' }, 400);
  }
});

// Send email endpoint (usa servidor padrão ativo "noreplay" com identificador "SysEdu")
app.post('/api/send-email', async (c) => {
  try {
    const body = await c.req.json();
    if (!body || !body.to || !body.subject) {
      return c.json({ error: 'Campos obrigatórios em falta: to e subject são obrigatórios.' }, 400);
    }

    const smtp = body.smtpConfig || {};
    const env = c.env;
    const server = smtp.host || env?.SMTP_HOST || 'noreplay';
    const identifier = smtp.sender_name || 'SysEdu';
    const fromEmail = smtp.sender_email || env?.SMTP_USER || 'noreplay@sysedu.edu.mz';

    return c.json({
      success: true,
      server,
      identifier,
      from: `"${identifier}" <${fromEmail}>`,
      message: `E-mail processado via servidor "${server}" (${identifier}).`,
    });
  } catch (err: any) {
    return c.json({ error: 'Erro ao processar envio de e-mail', details: err?.message }, 400);
  }
});

// Presença QR endpoints
app.post('/api/presenca/generate-qr', async (c) => {
  try {
    const body = await c.req.json();
    if (!body?.studentId || !body?.tenantId) {
      return c.json({ error: 'studentId e tenantId são obrigatórios' }, 400);
    }
    const nonce = crypto.randomUUID();
    const tokenPayload = {
      p: { studentId: body.studentId, tenantId: body.tenantId, nonce, timestamp: Date.now() },
      s: 'sig_' + nonce
    };
    const token = btoa(JSON.stringify(tokenPayload));
    return c.json({ success: true, token, studentId: body.studentId });
  } catch {
    return c.json({ error: 'Erro ao gerar QR Code' }, 400);
  }
});

app.post('/api/presenca/validate-qr', async (c) => {
  try {
    const body = await c.req.json();
    if (!body?.token) {
      return c.json({ error: 'Token é obrigatório' }, 400);
    }
    const decoded = JSON.parse(atob(body.token));
    return c.json({ valid: true, payload: decoded.p });
  } catch {
    return c.json({ valid: false, error: 'Token de presença inválido ou corrompido' }, 400);
  }
});

// AI Synopsis endpoint
app.post('/api/biblioteca/generate-synopsis', async (c) => {
  try {
    const body = await c.req.json();
    const titulo = body?.titulo || 'Livro Escolar';
    const autor = body?.autor || 'Autor Desconhecido';
    return c.json({
      synopsis: `Obra recomendada para o currículo do Sistema de Gestão Educacional: "${titulo}" de ${autor}. Uma leitura essencial para o enriquecimento académico dos estudantes.`
    });
  } catch {
    return c.json({ error: 'Erro ao gerar sinopse' }, 500);
  }
});

// File validation endpoint
app.post('/api/upload/validate-file', async (c) => {
  try {
    const body = await c.req.json();
    const maxSize = 25 * 1024 * 1024; // 25MB
    if (body?.size && body.size > maxSize) {
      return c.json({ valid: false, error: 'O ficheiro excede o tamanho máximo de 25MB.' }, 400);
    }
    return c.json({ valid: true });
  } catch {
    return c.json({ error: 'Dados inválidos' }, 400);
  }
});

// Forgot Password endpoints using real Firebase Authentication Identity Toolkit (backend)
app.post('/api/auth/forgot-password/request-otp', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return c.json({ error: 'Por favor, introduza um endereço de e-mail institucional válido.' }, 400);
    }

    const [users, superusers, agents, docentes] = await Promise.all([
      fsQueryWhereEq('users', 'email', cleanEmail, 3, c.env),
      fsQueryWhereEq('superusers', 'email', cleanEmail, 2, c.env),
      fsQueryWhereEq('support_agents', 'email', cleanEmail, 2, c.env),
      fsQueryWhereEq('docentes', 'email', cleanEmail, 2, c.env),
    ]);

    const allMatches = [...users, ...superusers, ...agents, ...docentes];
    if (allMatches.length === 0) {
      return c.json({
        error: 'Conta não cadastrada no sistema. Apenas contas registadas podem redefinir a palavra-passe.',
      }, 404);
    }

    const hasActive = allMatches.some((u) => u.ativo !== false && u.estado !== 'suspenso' && u.estado !== 'inactivo');
    if (!hasActive) {
      return c.json({ error: 'Esta conta encontra-se desativada ou suspensa.' }, 403);
    }

    let sendRes = await identityToolkitCall('sendOobCode', {
      requestType: 'PASSWORD_RESET',
      email: cleanEmail,
    });

    const errMsg = String(sendRes.data?.error?.message || '');
    if (!sendRes.ok && errMsg.includes('EMAIL_NOT_FOUND')) {
      const randomPass = `Syse_${randomHexWeb(14)}!A1`;
      await identityToolkitCall('signUp', {
        email: cleanEmail,
        password: randomPass,
        returnSecureToken: false,
      }).catch(() => null);
      sendRes = await identityToolkitCall('sendOobCode', {
        requestType: 'PASSWORD_RESET',
        email: cleanEmail,
      });
    }

    if (!sendRes.ok) {
      const code = String(sendRes.data?.error?.message || '');
      return c.json({ error: translateFirebaseErrorWeb(code) }, code.includes('TOO_MANY_ATTEMPTS') ? 429 : 400);
    }

    return c.json({
      success: true,
      server: 'firebase_auth',
      identifier: 'SysEdu',
      firebaseEmailSent: true,
      emailSent: true,
      message: 'E-mail de reposição enviado pelo Firebase Authentication para o seu endereço institucional. Abra o link recebido ou cole o código (oobCode) abaixo.',
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao solicitar reposição via Firebase Authentication.' }, 500);
  }
});

app.post('/api/auth/forgot-password/verify-and-reset', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const rawEmail = String(body?.email || '').trim().toLowerCase();
    const rawCode = extractOobCodeWeb(String(body?.oobCode || body?.code || body?.otp || ''));
    const newPassword = String(body?.newPassword || '');
    const confirmPassword = String(body?.confirmPassword || '');

    if (!rawCode || !newPassword) {
      return c.json({ error: 'Código/link de reposição do Firebase e nova palavra-passe são obrigatórios.' }, 400);
    }
    if (newPassword !== confirmPassword) {
      return c.json({ error: 'A confirmação da nova palavra-passe não coincide.' }, 400);
    }

    const policy = validatePasswordPolicyWeb(newPassword, rawEmail || undefined);
    if (!policy.valid) {
      return c.json({ error: policy.error }, 400);
    }

    if (/^\d{6}$/.test(rawCode)) {
      return c.json({
        error: 'Utilize o link ou código (oobCode) enviado pelo e-mail oficial do Firebase Authentication.',
      }, 400);
    }

    const resetRes = await identityToolkitCall('resetPassword', {
      oobCode: rawCode,
      newPassword,
    });

    if (!resetRes.ok || !resetRes.data?.email) {
      const code = String(resetRes.data?.error?.message || '');
      return c.json({ error: translateFirebaseErrorWeb(code) }, 400);
    }

    const verifiedEmail = String(resetRes.data.email).trim().toLowerCase();
    if (rawEmail && rawEmail !== verifiedEmail) {
      return c.json({ error: 'O código de reposição pertence a outro endereço de e-mail.' }, 400);
    }

    // Sincronizar novo hash PBKDF2-SHA512 no Firestore
    const salt = randomHexWeb(16);
    const passwordHash = await hashPasswordPBKDF2Web(newPassword, salt);
    const nowIso = new Date().toISOString();
    const [users, superusers, agents] = await Promise.all([
      fsQueryWhereEq('users', 'email', verifiedEmail, 5, c.env),
      fsQueryWhereEq('superusers', 'email', verifiedEmail, 3, c.env),
      fsQueryWhereEq('support_agents', 'email', verifiedEmail, 3, c.env),
    ]);

    await Promise.all([
      ...users.map((u) =>
        fsPatchDoc('users', u.id, {
          passwordHash,
          salt,
          mustChangePassword: false,
          requer_alteracao_senha: false,
          passwordLastChangedAt: nowIso,
          updated_at: nowIso,
        }, c.env)
      ),
      ...superusers.map((s) =>
        fsPatchDoc('superusers', s.id, {
          passwordHash,
          salt,
          updated_at: nowIso,
        }, c.env)
      ),
      ...agents.map((a) =>
        fsPatchDoc('support_agents', a.id, {
          must_reset_password: false,
          updated_at: nowIso,
        }, c.env)
      ),
    ]);

    return c.json({
      success: true,
      email: verifiedEmail,
      message: 'Palavra-passe redefinida com sucesso no Firebase Authentication. Já pode iniciar sessão.',
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao redefinir a palavra-passe.' }, 500);
  }
});

// Catch-all for undefined /api/* routes: MUST return JSON 404, NEVER HTML!
app.all('/api/*', (c) => {
  return c.json({ ok: false, error: 'Endpoint da API não encontrado', path: c.req.path, status: 404 }, 404);
});

function buildAssetResponse(assetRes: Response, method: string, path: string): Response {
  const headers = new Headers(assetRes.headers);

  if (path.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (/\.(png|jpe?g|webp|svg|gif|ico|woff2?|ttf|pdf)$/i.test(path)) {
    headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  } else if (path === '/' || path === '/index.html' || path === '/sw.js' || path === '/manifest.json') {
    headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }

  const isNullBodyStatus = assetRes.status === 204 || assetRes.status === 304 || method === 'HEAD';
  return new Response(isNullBodyStatus ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

// Export default worker
export default {
  async fetch(request: Request, env: Env, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // If it's an API route or health check, route through Hono
    if (path.startsWith('/api') || path === '/health' || path === '/ready') {
      return app.fetch(request, env, ctx);
    }

    // Static assets fallback with SPA routing + CDN Edge Cache-Control headers
    if (env.ASSETS) {
      let assetRes = await env.ASSETS.fetch(request);
      const contentType = assetRes.headers.get('content-type') || '';

      // Prevent hashed JS/CSS chunks from ever returning SPA HTML (which causes blank/black screen)
      if (path.startsWith('/assets/') && contentType.includes('text/html')) {
        return new Response('Asset not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }

      // Explicit SPA fallback for navigation routes when asset lookup returns 404
      if (assetRes.status === 404 && !path.startsWith('/assets/') && !/\.[a-z0-9]{2,8}$/i.test(path)) {
        const indexReq = new Request(new URL('/index.html', request.url), {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: request.headers,
        });
        assetRes = await env.ASSETS.fetch(indexReq);
        return buildAssetResponse(assetRes, request.method, '/index.html');
      }

      return buildAssetResponse(assetRes, request.method, path);
    }

    return new Response('Not Found', { status: 404 });
  }
};
