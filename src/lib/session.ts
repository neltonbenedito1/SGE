/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sessão própria do SysEdu (substitui o Firebase Auth no cliente).
 * - Login por POST /api/auth/login → token de sessão (`st1.…`) + CSRF + cookies httpOnly.
 * - O token de sessão é usado como "idToken": `Authorization: Bearer <token>` funciona em todas as rotas.
 * - Expõe um objeto `auth` com a mesma forma essencial do Firebase Auth (currentUser, onAuthStateChanged,
 *   signOut) para que o resto da aplicação continue a funcionar sem reescrita.
 */

import { setDbAuthProvider } from './db';

const SESSION_KEY = 'sysedu_session_id';
const CSRF_KEY = 'sysedu_csrf_token';
const PROFILE_KEY = 'sysedu_auth_profile';

export interface SessionProfile {
  uid: string;
  email: string;
  nome?: string;
  role: string;
  tenant_id: string;
}

export interface SessionClaims {
  role: string;
  tenant_id: string;
  super_admin: boolean;
  must_reset_password?: boolean;
  [k: string]: unknown;
}

export interface SessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  tenantId: string | null;
  emailVerified: boolean;
  isAnonymous: boolean;
  providerData: any[];
  getIdToken(forceRefresh?: boolean): Promise<string>;
  getIdTokenResult(forceRefresh?: boolean): Promise<{ token: string; claims: SessionClaims }>;
}

export class AuthError extends Error {
  code: string;
  profile?: SessionProfile;
  constructor(code: string, message: string, profile?: SessionProfile) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.profile = profile;
  }
}

type Listener = (user: SessionUser | null) => void;
const listeners = new Set<Listener>();
let current: SessionUser | null = null;

function safeGet(k: string): string {
  try {
    return localStorage.getItem(k) || '';
  } catch {
    return '';
  }
}
function safeSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
function safeDel(k: string) {
  try {
    localStorage.removeItem(k);
  } catch {}
}

export function getSessionToken(): string {
  return safeGet(SESSION_KEY);
}
export function getCsrfToken(): string {
  try {
    const m = document.cookie.match(/(?:^|;\s*)sysedu_csrf_token=([^;]+)/);
    if (m?.[1]) return decodeURIComponent(m[1]);
  } catch {}
  return safeGet(CSRF_KEY);
}

/** Cabeçalhos de autenticação para fetch() às rotas /api (Bearer + sessão + CSRF). */
export function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { ...extra };
  const token = getSessionToken();
  if (token) {
    h['Authorization'] = `Bearer ${token}`;
    h['x-session-id'] = token;
  }
  const csrf = getCsrfToken();
  if (csrf) h['x-csrf-token'] = csrf;
  return h;
}

function buildUser(profile: SessionProfile): SessionUser {
  const role = profile.role || '';
  const claims = (): SessionClaims => ({
    role,
    tenant_id: profile.tenant_id,
    super_admin: role === 'super_admin' || role === 'superadmin',
  });
  return {
    uid: profile.uid,
    email: profile.email || null,
    displayName: profile.nome || null,
    tenantId: profile.tenant_id || null,
    emailVerified: true,
    isAnonymous: false,
    providerData: [],
    getIdToken: async () => getSessionToken(),
    getIdTokenResult: async () => ({ token: getSessionToken(), claims: claims() }),
  };
}

function setCurrent(profile: SessionProfile | null) {
  current = profile ? buildUser(profile) : null;
  auth.currentUser = current;
  if (profile) safeSet(PROFILE_KEY, JSON.stringify(profile));
  else safeDel(PROFILE_KEY);
  for (const l of [...listeners]) {
    try {
      l(current);
    } catch {}
  }
}

export function storeSession(sessionId?: string, csrfToken?: string) {
  if (sessionId) safeSet(SESSION_KEY, sessionId);
  if (csrfToken) safeSet(CSRF_KEY, csrfToken);
}

export function clearStoredSession() {
  safeDel(SESSION_KEY);
  safeDel(CSRF_KEY);
}

/** Login por e-mail/palavra-passe. Lança AuthError com códigos compatíveis com o Firebase. */
export async function signInWithEmailAndPassword(_auth: unknown, email: string, password: string): Promise<{ user: SessionUser }> {
  let res: Response;
  try {
    res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password }),
    });
  } catch {
    throw new AuthError('auth/network-request-failed', 'Sem ligação ao servidor. Verifique a sua rede.');
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    if (res.status === 429) throw new AuthError('auth/too-many-requests', data?.error || 'Demasiadas tentativas.');
    if (res.status === 403) throw new AuthError('auth/user-disabled', data?.error || 'Conta desativada.');
    throw new AuthError('auth/invalid-credential', data?.error || 'Credenciais inválidas.');
  }
  const u = data.user || {};
  const profile: SessionProfile = {
    uid: String(u.id || u.uid || ''),
    email: String(u.email || email).trim().toLowerCase(),
    nome: u.nome,
    role: String(u.role || u.tipo || ''),
    tenant_id: String(u.tenant_id || ''),
  };
  if (data.mustChangePassword) {
    // Sem sessão utilizável até trocar a palavra-passe: o chamador abre o fluxo de primeiro acesso.
    throw new AuthError('auth/must-change-password', 'É necessário definir uma nova palavra-passe.', {
      ...profile,
    });
  }
  storeSession(data.sessionId, data.csrfToken);
  setCurrent(profile);
  return { user: current! };
}

export async function signOut(): Promise<void> {
  try {
    await fetch('/api/auth/session/logout', { method: 'POST', credentials: 'include', headers: getAuthHeaders() });
  } catch {}
  clearStoredSession();
  setCurrent(null);
}

/** Repõe a sessão após recarregar a página (valida no servidor). */
export async function restoreSession(): Promise<SessionUser | null> {
  const token = getSessionToken();
  if (!token && !safeGet(PROFILE_KEY)) return null;
  try {
    const res = await fetch('/api/auth/session/verify', { credentials: 'include', headers: getAuthHeaders() });
    if (!res.ok) throw new Error('invalid');
    const data: any = await res.json();
    if (!data?.authenticated) throw new Error('invalid');
    let stored: Partial<SessionProfile> = {};
    try {
      stored = JSON.parse(safeGet(PROFILE_KEY) || '{}');
    } catch {}
    setCurrent({
      uid: String(data.user.userId),
      email: String(data.user.email || stored.email || ''),
      nome: stored.nome,
      role: String(data.user.role || ''),
      tenant_id: String(data.user.tenantId || ''),
    });
    return current;
  } catch (e: any) {
    if (e?.message === 'invalid') {
      clearStoredSession();
      setCurrent(null);
    }
    return current;
  }
}

export const auth = {
  currentUser: null as SessionUser | null,
  signOut,
};

export function onAuthStateChanged(_auth: unknown, cb: Listener): () => void {
  listeners.add(cb);
  // Notifica o estado atual (e tenta repor a sessão) de forma assíncrona, como o Firebase.
  Promise.resolve().then(async () => {
    if (!current) await restoreSession();
    if (listeners.has(cb)) cb(current);
  });
  return () => listeners.delete(cb);
}

// A camada de dados envia o token de sessão em cada pedido.
setDbAuthProvider(async () => getAuthHeaders());
