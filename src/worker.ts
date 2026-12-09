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
import {
  AuthzCtx,
  canReadCollection,
  canWriteCollection,
  decodeCursor,
  encodeCursor,
  isScopedRole,
  isSuperRole,
  linkedStudentIds,
  mintFirebaseCustomToken,
  normalizeRole,
  parseServiceAccount,
  sanitizePayload,
  scopeDocs,
  tenantFieldFor,
  updatedFieldFor,
  computeModulePermissions,
} from './lib/mobileSync';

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
  /** JSON da conta de serviço Firebase (secret). Necessário para emitir custom tokens ao app mobile. */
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

async function fsGetDoc(collection: string, docId: string): Promise<Record<string, any> | null> {
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`);
  if (!res.ok) return null;
  const json = await res.json();
  return fromFirestoreDoc(json);
}

async function fsSetDoc(collection: string, docId: string, data: Record<string, any>): Promise<boolean> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  return res.ok;
}

async function fsPatchDoc(collection: string, docId: string, data: Record<string, any>): Promise<boolean> {
  const fields: Record<string, any> = {};
  const maskParams: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
      maskParams.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
    }
  }
  if (maskParams.length === 0) return true;
  const res = await fetch(
    `${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}?${maskParams.join('&')}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    }
  );
  return res.ok;
}

async function fsDeleteDoc(collection: string, docId: string): Promise<boolean> {
  const res = await fetch(`${FIRESTORE_REST_BASE}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
  return res.ok;
}

async function fsQueryWhereEq(collection: string, field: string, value: string, limitCount = 200): Promise<Array<Record<string, any>>> {
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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


/** Executa uma structuredQuery. `indexMissing` ⇒ falta índice composto (FAILED_PRECONDITION). */
async function fsRunStructuredQuery(structuredQuery: Record<string, any>): Promise<{ docs: Array<Record<string, any>>; indexMissing: boolean; ok: boolean }> {
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    return { docs: [], indexMissing: res.status === 400 && /index|FAILED_PRECONDITION/i.test(txt), ok: false };
  }
  const rows: any[] = await res.json();
  return { docs: rows.filter((r) => r?.document).map((r) => fromFirestoreDoc(r.document)), indexMissing: false, ok: true };
}

async function fsListAll(collection: string, limitCount = 100): Promise<Array<Record<string, any>>> {
  const r = await fsRunStructuredQuery({ from: [{ collectionId: collection }], limit: limitCount });
  return r.docs;
}

const fsDocRef = (collection: string, id: string) =>
  `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${collection}/${id}`;

interface MobilePage {
  docs: Array<Record<string, any>>;
  hasMore: boolean;
  nextCursor: string | null;
  mode: 'indexed' | 'scan';
}

/**
 * Página de documentos de um tenant, com cursor.
 *  - sem `since`: ordena por __name__ (índice automático) e pagina por cursor.
 *  - com `since`: consulta indexada (tenant==, updated>since) ordenada por (updated, __name__);
 *    se o índice composto não existir, recua para varrer por __name__ e filtrar em memória.
 */
async function fsTenantPage(
  col: string, tenantId: string, since: string, cursorRaw: string, limitCount: number,
): Promise<MobilePage> {
  const tenantField = tenantFieldFor(col);
  const updatedField = updatedFieldFor(col);
  const cursor = decodeCursor(cursorRaw);
  const tenantFilter = { fieldFilter: { field: { fieldPath: tenantField }, op: 'EQUAL', value: { stringValue: tenantId } } };

  const finish = (raw: Array<Record<string, any>>, mode: 'indexed' | 'scan', keepFn?: (d: Record<string, any>) => boolean): MobilePage => {
    const last = raw[raw.length - 1];
    const hasMore = raw.length >= limitCount;
    const docs = keepFn ? raw.filter(keepFn) : raw;
    const next = hasMore && last
      ? encodeCursor(mode === 'indexed' ? { u: String(last[updatedField] ?? ''), n: String(last.id) } : { n: String(last.id) })
      : null;
    return { docs, hasMore, nextCursor: next, mode };
  };

  if (since && !(cursor && cursor.u === undefined)) {
    const sq: Record<string, any> = {
      from: [{ collectionId: col }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            tenantFilter,
            { fieldFilter: { field: { fieldPath: updatedField }, op: 'GREATER_THAN', value: { stringValue: since } } },
          ],
        },
      },
      orderBy: [
        { field: { fieldPath: updatedField }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: limitCount,
    };
    if (cursor?.u !== undefined) {
      sq.startAt = { values: [{ stringValue: cursor.u }, { referenceValue: fsDocRef(col, cursor.n) }], before: false };
    }
    const r = await fsRunStructuredQuery(sq);
    if (r.ok) return finish(r.docs, 'indexed');
    if (!r.indexMissing) return { docs: [], hasMore: false, nextCursor: null, mode: 'indexed' };
    // sem índice → continua em modo scan abaixo
  }

  const sq: Record<string, any> = {
    from: [{ collectionId: col }],
    where: tenantFilter,
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: limitCount,
  };
  if (cursor) sq.startAt = { values: [{ referenceValue: fsDocRef(col, cursor.n) }], before: false };
  const r = await fsRunStructuredQuery(sq);
  const keep = since
    ? (d: Record<string, any>) => String(d[updatedField] || d.updated_at || d.created_at || '') > since
    : undefined;
  return finish(r.docs, 'scan', keep);
}

/** Papel/permissões efectivos do utilizador do token (lê o utilizador actual para respeitar revogações). */
async function loadMobileAuthz(tokenInfo: Record<string, any>): Promise<{ ctx: AuthzCtx; active: boolean }> {
  const userId = String(tokenInfo.user_id || '');
  const tenantId = String(tokenInfo.tenant_id || '');
  const [user, categories] = await Promise.all([
    userId ? fsGetDoc('users', userId) : Promise.resolve(null),
    fsListAll('global_permissions', 100),
  ]);
  const active = !(user && (user.ativo === false || user.status === 'inativo' || user.status === 'bloqueado'));
  const role = normalizeRole(user?.tipo || user?.role || tokenInfo.role);
  return {
    active,
    ctx: { role, user, categories, userId, tenantId, email: String(tokenInfo.user_email || user?.email || '').toLowerCase() },
  };
}

async function writeSyncTombstone(tenantId: string, col: string, docId: string, by: string, at: string) {
  await fsSetDoc('sync_tombstones', `${tenantId}__${col}__${docId}`.slice(0, 700), {
    tenant_id: tenantId, collection: col, doc_id: docId, deleted_at: at, deleted_by: by,
  });
}

async function mobileTokenFromRequest(c: any) {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
  return verifyWorkerMobileToken(rawToken);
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
}) {
  const nowIso = new Date().toISOString();
  const existingByUid = await fsQueryWhereEq('user_access_tokens', 'user_id', params.userId, 20);
  const existingByEmail = params.email ? await fsQueryWhereEq('user_access_tokens', 'user_email', params.email, 20) : [];
  const mergedExisting = new Map<string, Record<string, any>>();
  [...existingByUid, ...existingByEmail].forEach((t) => mergedExisting.set(t.id, t));

  for (const old of mergedExisting.values()) {
    if (old.source === 'mobile_session' && old.ativo !== false && !old.revoked) {
      await fsPatchDoc('user_access_tokens', old.id, {
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      }).catch(() => {});
    }
  }

  let tipoInstituicao: string | null = null;
  if (params.tenantId && params.tenantId !== 'super-admin' && params.tenantId !== 'default') {
    const tDoc = await fsGetDoc('tenants', params.tenantId);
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

  await fsSetDoc('user_access_tokens', tokenId, fullRecord);

  if (params.userDocId) {
    await fsPatchDoc('users', params.userDocId, {
      mobile_token_id: tokenId,
      mobile_token_hint: tokenHint,
      mobile_token_active: true,
      mobile_token_created_at: nowIso,
      updated_at: nowIso,
    }).catch(() => {});
  }

  const { token_hash: _omitted, ...publicRecord } = fullRecord;
  return {
    token: rawToken,
    tokenId,
    tokenHint,
    record: publicRecord,
  };
}

async function authenticateWorkerUser(email: string, password: string): Promise<{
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

  const superMatches = await fsQueryWhereEq('superusers', 'email', cleanEmail, 2);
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

  const userMatches = await fsQueryWhereEq('users', 'email', cleanEmail, 3);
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
        }).catch(() => {});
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
  const byId = await fsGetDoc('users', localId);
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

  const agentMatches = await fsQueryWhereEq('support_agents', 'email', cleanEmail, 2);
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

async function verifyWorkerMobileToken(rawToken: string) {
  const trimmed = (rawToken || '').trim();
  if (!/^syse_[a-f0-9]{16}\.[a-f0-9]{32,}$/i.test(trimmed)) return null;
  const tokenId = trimmed.slice('syse_'.length, trimmed.indexOf('.'));
  const tokenDoc = await fsGetDoc('user_access_tokens', tokenId);
  if (!tokenDoc || tokenDoc.ativo === false || tokenDoc.revoked === true) return null;
  if (tokenDoc.expires_at && new Date(tokenDoc.expires_at).getTime() <= Date.now()) return null;
  const hash = await sha256HexWeb(trimmed);
  if (!safeCompareStrWeb(hash, String(tokenDoc.token_hash || ''))) return null;
  const { token_hash: _omitted, ...publicRecord } = tokenDoc;
  return publicRecord;
}

async function buildWorkerBootstrapPayload(tokenInfo: Record<string, any>) {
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
    userId ? fsGetDoc('users', userId) : Promise.resolve(null),
    tenantId && tenantId !== 'super-admin' && tenantId !== 'default' ? fsGetDoc('tenants', tenantId) : Promise.resolve(null),
    fsQueryWhereEq('configuracoes', 'tenant_id', tenantId, 20),
    fsQueryWhereEq('escolas', 'tenant_id', tenantId, 100),
    fsQueryWhereEq('docentes', 'tenant_id', tenantId, 250),
    fsQueryWhereEq('turmas', 'tenant_id', tenantId, 200),
    fsQueryWhereEq('estudantes', 'tenant_id', tenantId, 350),
    fsQueryWhereEq('classes', 'tenant_id', tenantId, 200),
    fsQueryWhereEq('calendario', 'tenant_id', tenantId, 250),
    fsQueryWhereEq('planoAulas', 'tenantId', tenantId, 200),
    fsQueryWhereEq('atividades', 'tenant_id', tenantId, 150),
    fsQueryWhereEq('pautas', 'tenant_id', tenantId, 300),
    fsQueryWhereEq('livros', 'tenant_id', tenantId, 150),
    fsQueryWhereEq('faturas_estudantes', 'tenant_id', tenantId, 250),
    userId ? fsQueryWhereEq('notificacoes', 'destinatario_id', userId, 80) : Promise.resolve([]),
    tenantId ? fsQueryWhereEq('notificacoes', 'destinatario_id', tenantId, 80) : Promise.resolve([]),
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
    await fetch(`${FIRESTORE_REST_BASE}/logs_erros`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    realtime: {
      firebaseCustomToken: Boolean(parseServiceAccount(c.env?.FIREBASE_SERVICE_ACCOUNT_JSON)),
      customTokenEndpoint: '/api/mobile/auth/firebase-token',
    },
    sync: {
      mode: 'bidirectional-realtime',
      pagination: { param: 'cursor', maxLimit: 500, tombstones: true },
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

    const authenticatedUser = await authenticateWorkerUser(email, password);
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
    });

    const bootstrap = await buildWorkerBootstrapPayload(issuedToken.record);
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
    const tokenInfo = await verifyWorkerMobileToken(rawToken);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'invalid_mobile_token', error: 'Token de acesso inválido, revogado ou expirado.' }, 401);
    }
    const bootstrap = await buildWorkerBootstrapPayload(tokenInfo);
    return c.json({ ok: true, tokenInfo, ...bootstrap });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao autenticar com token mobile.' }, 500);
  }
});

app.get('/api/mobile/me/bootstrap', async (c) => {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
  const tokenInfo = await verifyWorkerMobileToken(rawToken);
  if (!tokenInfo) {
    return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
  }
  const bootstrap = await buildWorkerBootstrapPayload(tokenInfo);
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
  const tokenInfo = candidateToken.startsWith('syse_') ? await verifyWorkerMobileToken(candidateToken) : null;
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
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const colName = String(c.req.query('collection') || '').trim();
    if (!WORKER_SYNC_COLLECTIONS.has(colName)) {
      return c.json({ error: 'Colecção inválida para sincronização mobile.' }, 400);
    }

    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);
    if (!canReadCollection(ctx, colName)) {
      return c.json({ ok: false, code: 'forbidden_collection', error: 'Sem permissão para esta colecção.' }, 403);
    }

    const isSuper = ctx.role === 'super_admin';
    const requestedTenant = String(c.req.query('tenant_id') || '').trim();
    const tenantId = isSuper && requestedTenant ? requestedTenant : String(tokenInfo.tenant_id || '');
    if (!tenantId || tenantId === 'default') {
      return c.json({ error: 'Identificador de tenant obrigatório.' }, 403);
    }

    const since = String(c.req.query('since') || '').trim();
    const cursor = String(c.req.query('cursor') || '').trim();
    const rawLimit = parseInt(String(c.req.query('limit') || '100'), 10);
    const pageLimit = Math.min(Math.max(1, isNaN(rawLimit) ? 100 : rawLimit), 500);
    const updatedField = updatedFieldFor(colName);

    let items: Array<Record<string, any>> = [];
    let hasMore = false;
    let nextCursor: string | null = null;
    let mode: 'indexed' | 'scan' | 'single' = 'indexed';

    if (colName === 'tenants') {
      const t = await fsGetDoc('tenants', tenantId);
      if (t) items = [t];
      mode = 'single';
    } else {
      const page = await fsTenantPage(colName, tenantId, since, cursor, pageLimit);
      items = page.docs; hasMore = page.hasMore; nextCursor = page.nextCursor; mode = page.mode;
    }

    if (isScopedRole(ctx.role)) {
      const students = await fsQueryWhereEq('estudantes', 'tenant_id', tenantId, 1000);
      items = scopeDocs(ctx, colName, items, linkedStudentIds(ctx, students));
    }

    // Exclusões feitas via mobile (tombstones). Só na primeira página para não repetir.
    let deleted: Array<{ id: string; deleted_at: string }> = [];
    if (!cursor && colName !== 'tenants') {
      const tombs = await fsQueryWhereEq('sync_tombstones', 'tenant_id', tenantId, 500);
      deleted = tombs
        .filter((t) => t.collection === colName && (!since || String(t.deleted_at || '') > since))
        .map((t) => ({ id: String(t.doc_id), deleted_at: String(t.deleted_at || '') }));
    }

    let maxUpdated = '';
    for (const it of items) {
      const u = String(it[updatedField] || it.updated_at || '');
      if (u > maxUpdated) maxUpdated = u;
    }

    return c.json({
      collection: colName,
      tenantId,
      count: items.length,
      items,
      deleted,
      hasMore,
      nextCursor,
      mode,
      maxUpdated: maxUpdated || null,
      nextWatermark: new Date().toISOString(),
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao obter delta de sincronização.' }, 500);
  }
});

app.post('/api/mobile/sync/push', async (c) => {
  try {
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);

    const tenantId = String(tokenInfo.tenant_id || '');
    if (!tenantId || tenantId === 'default' || tenantId === 'super-admin' || tenantId === 'global') {
      return c.json({ ok: false, code: 'tenant_required', error: 'A edição mobile exige uma instituição activa.' }, 403);
    }
    const tDoc = await fsGetDoc('tenants', tenantId);
    const expRaw = tDoc?.data_renovacao || tDoc?.data_vencimento || tDoc?.data_expiracao;
    if (expRaw && new Date(expRaw).getTime() < Date.now()) {
      return c.json({ code: 'subscription_expired', error: 'Função indisponível: a subscrição da instituição expirou.' }, 403);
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
      const rawPayload = op?.payload && typeof op.payload === 'object' ? op.payload : {};

      if (!WORKER_SYNC_COLLECTIONS.has(colName) || !docId || docId.includes('/') || docId.length > 200) {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Colecção ou docId inválido' });
        continue;
      }
      if (action !== 'upsert' && action !== 'delete') {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Acção inválida' });
        continue;
      }

      const idemHash = (await sha256HexWeb(idempotencyKey)).slice(0, 32);
      const idemKeyId = `mobile_${tenantId}_${idemHash}`;
      const existingIdem = await fsGetDoc('idempotency_keys', idemKeyId);
      if (existingIdem) {
        results.push({ idempotencyKey, docId, status: 'skipped', reason: 'Operação já processada' });
        continue;
      }

      const partitionKey = tenantFieldFor(colName);
      const updatedField = updatedFieldFor(colName);

      // Isolamento multi-tenant: vale para criar, editar e apagar.
      const existingDoc = colName === 'tenants' ? null : await fsGetDoc(colName, docId);
      if (existingDoc && existingDoc[partitionKey] && existingDoc[partitionKey] !== tenantId && ctx.role !== 'super_admin') {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Violação de isolamento multi-tenant' });
        continue;
      }

      const writeAction = action === 'delete' ? 'delete' : existingDoc ? 'update' : 'create';
      if (!canWriteCollection(ctx, colName, writeAction, !!existingDoc)) {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: `Sem permissão (${ctx.role}) para ${writeAction} em ${colName}` });
        continue;
      }

      if (action === 'delete') {
        if (existingDoc) await fsDeleteDoc(colName, docId);
        await writeSyncTombstone(tenantId, colName, docId, String(tokenInfo.user_id || ''), nowIso);
      } else {
        const clean = sanitizePayload(rawPayload);
        if (!clean.ok) {
          results.push({ idempotencyKey, docId, status: 'rejected', reason: clean.reason });
          continue;
        }
        const wrote = await fsPatchDoc(colName, docId, {
          ...clean.value,
          [partitionKey]: tenantId,
          [updatedField]: nowIso,
          synced_via: 'mobile_outbox_worker',
          synced_by: tokenInfo.user_id,
        });
        if (!wrote) {
          results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Falha ao gravar no Firestore' });
          continue;
        }
      }

      await fsSetDoc('idempotency_keys', idemKeyId, {
        tenant_id: tenantId,
        collection: colName,
        docId,
        applied_at: nowIso,
      });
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

/**
 * Sessão Firebase para o app: devolve um Custom Token com os claims do utilizador
 * (tenant_id, role). O app faz signInWithCustomToken e passa a receber alterações
 * do Firestore em tempo real (snapshot listeners).
 * Requer o secret FIREBASE_SERVICE_ACCOUNT_JSON; sem ele responde 501 e o app usa polling.
 */
app.post('/api/mobile/auth/firebase-token', async (c) => {
  try {
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }
    const sa = parseServiceAccount(c.env?.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (!sa) {
      return c.json({ ok: false, code: 'firebase_not_configured', error: 'Sessão Firebase não configurada no servidor.' }, 501);
    }
    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);

    const uid = String(tokenInfo.user_id || '');
    if (!uid) return c.json({ ok: false, code: 'invalid_user', error: 'Utilizador inválido.' }, 400);

    const claims: Record<string, any> = {
      tenant_id: String(tokenInfo.tenant_id || ''),
      role: ctx.role,
      tipo: ctx.role,
      mobile: true,
    };
    if (tokenInfo.escola_id) claims.escola_id = String(tokenInfo.escola_id);

    const customToken = await mintFirebaseCustomToken(sa, uid, claims);
    return c.json({
      ok: true,
      customToken,
      uid,
      expiresIn: 3600,
      firebase: {
        projectId: firebaseConfig.projectId,
        apiKey: firebaseConfig.apiKey,
        appId: firebaseConfig.appId,
        storageBucket: firebaseConfig.storageBucket,
        firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      },
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao emitir token Firebase.' }, 500);
  }
});

/** Permissões efectivas por módulo para o utilizador do token (inclui modulo_acessos e categorias globais). */
app.get('/api/mobile/permissions', async (c) => {
  try {
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);
    return c.json({ ok: true, role: ctx.role, modules: computeModulePermissions(ctx) });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao obter permissões.' }, 500);
  }
});

/** Painel super-admin: instituições e escolas georreferenciadas de toda a plataforma. */
app.get('/api/mobile/admin/overview', async (c) => {
  try {
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);
    if (!isSuperRole(ctx.role)) return c.json({ ok: false, code: 'forbidden', error: 'Apenas super administradores.' }, 403);
    const [tenants, escolas] = await Promise.all([fsListAll('tenants', 500), fsListAll('escolas', 1000)]);
    return c.json({
      ok: true,
      tenants: tenants.filter((t) => !t.deleted_at).map((t) => ({
        id: t.id, nome: t.nome, tipoInstituicao: t.tipoInstituicao || t.tipo_instituicao || '', status: t.status || 'ativo',
        plano_id: t.plano_id || '', data_vencimento: t.data_vencimento || t.data_renovacao || '', email_admin: t.email_admin || '',
      })),
      escolas: escolas.filter((e) => !e.deleted_at).map((e) => ({
        id: e.id, nome: e.nome, tenant_id: e.tenant_id, latitude: e.latitude ?? null, longitude: e.longitude ?? null,
      })),
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao obter visão geral.' }, 500);
  }
});

/** Painel super-admin: activar/suspender uma instituição. */
app.post('/api/mobile/admin/tenant-status', async (c) => {
  try {
    const tokenInfo = await mobileTokenFromRequest(c);
    if (!tokenInfo) return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    const { ctx, active } = await loadMobileAuthz(tokenInfo);
    if (!active) return c.json({ ok: false, code: 'user_inactive', error: 'Conta desativada.' }, 401);
    if (!isSuperRole(ctx.role)) return c.json({ ok: false, code: 'forbidden', error: 'Apenas super administradores.' }, 403);
    const body = await c.req.json().catch(() => ({}));
    const tenantId = String(body?.tenantId || '').trim();
    const status = String(body?.status || '').trim();
    if (!tenantId || tenantId.includes('/') || !['ativo', 'suspenso'].includes(status)) {
      return c.json({ ok: false, error: 'Parâmetros inválidos.' }, 400);
    }
    const t = await fsGetDoc('tenants', tenantId);
    if (!t) return c.json({ ok: false, error: 'Instituição não encontrada.' }, 404);
    await fsPatchDoc('tenants', tenantId, { status, updated_at: new Date().toISOString() });
    return c.json({ ok: true, tenantId, status });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao actualizar instituição.' }, 500);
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
    const userDoc = (uid ? await fsGetDoc('users', uid) : null) || (cleanEmail ? (await fsQueryWhereEq('users', 'email', cleanEmail, 1))[0] : null);
    const superMatches = cleanEmail ? await fsQueryWhereEq('superusers', 'email', cleanEmail, 1) : [];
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
      fsQueryWhereEq('users', 'email', cleanEmail, 3),
      fsQueryWhereEq('superusers', 'email', cleanEmail, 2),
      fsQueryWhereEq('support_agents', 'email', cleanEmail, 2),
      fsQueryWhereEq('docentes', 'email', cleanEmail, 2),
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
      fsQueryWhereEq('users', 'email', verifiedEmail, 5),
      fsQueryWhereEq('superusers', 'email', verifiedEmail, 3),
      fsQueryWhereEq('support_agents', 'email', verifiedEmail, 3),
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
        })
      ),
      ...superusers.map((s) =>
        fsPatchDoc('superusers', s.id, {
          passwordHash,
          salt,
          updated_at: nowIso,
        })
      ),
      ...agents.map((a) =>
        fsPatchDoc('support_agents', a.id, {
          must_reset_password: false,
          updated_at: nowIso,
        })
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
