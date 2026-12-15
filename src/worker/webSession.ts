/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sessões do Worker: tokens `st1.<payload>.<hmac>` no mesmo formato do servidor Node,
 * com espelho em `server_sessions` (inatividade/revogação) e revogação global em `user_revocations`.
 */

import { firestore } from '../../server/db/store';
import { b64urlDecode, b64urlEncode, hmacSha256B64Url, randomHex, safeCompare, sha256Hex } from './webCrypto';

export interface WebSession {
  userId: string;
  role: string;
  tenantId: string;
  email: string;
  nome?: string;
  createdAt: number;
  lastActivity: number;
  expiresAt: number;
  must_reset_password: boolean;
}

export const SESSION_INACTIVITY_MS = 30 * 60 * 1000;
export const SESSION_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_PERSIST_THROTTLE_MS = 60 * 1000;

export class MissingSecretError extends Error {
  constructor() {
    super('SESSION_SIGNING_SECRET não está configurado no Worker.');
  }
}

export function sessionSecret(env: { SESSION_SIGNING_SECRET?: string }): string {
  const s = env.SESSION_SIGNING_SECRET;
  if (!s || s.length < 32) throw new MissingSecretError();
  return s;
}

async function docIdOf(token: string): Promise<string> {
  return (await sha256Hex(token)).slice(0, 40);
}

export async function issueSession(
  env: { SESSION_SIGNING_SECRET?: string },
  data: Omit<WebSession, 'createdAt' | 'lastActivity' | 'expiresAt'> & { createdAt?: number },
): Promise<{ token: string; session: WebSession }> {
  const secret = sessionSecret(env);
  const now = Date.now();
  const revokedAfter = await getRevokedAfter(data.userId);
  const createdAt = Math.max(data.createdAt ?? now, revokedAfter > 0 ? revokedAfter + 1 : now);
  const session: WebSession = {
    ...data,
    createdAt,
    lastActivity: createdAt,
    expiresAt: createdAt + SESSION_MAX_LIFETIME_MS,
    must_reset_password: Boolean(data.must_reset_password),
  };
  const payload = {
    sid: crypto.randomUUID(),
    uid: session.userId,
    rol: session.role,
    tid: session.tenantId,
    eml: session.email,
    nom: session.nome || undefined,
    iat: session.createdAt,
    exp: session.expiresAt,
    mrp: session.must_reset_password,
  };
  const encoded = b64urlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const token = `st1.${encoded}.${await hmacSha256B64Url(secret, encoded)}`;

  await firestore.collection('server_sessions').doc(await docIdOf(token)).set({
    userId: session.userId,
    role: session.role,
    tenantId: session.tenantId,
    email: session.email,
    createdAt: session.createdAt,
    lastActivity: session.lastActivity,
    expiresAt: session.expiresAt,
    must_reset_password: session.must_reset_password,
    revoked: false,
  });
  return { token, session };
}

async function getRevokedAfter(userId: string): Promise<number> {
  if (!userId) return 0;
  try {
    const snap = await firestore.collection('user_revocations').doc(userId).get();
    return snap.exists ? Number(snap.data()?.revokedAfter || 0) : 0;
  } catch {
    return 0;
  }
}

/** Valida o token (assinatura + validade) e o estado no D1. Devolve null se inválida. */
export async function getWebSession(env: { SESSION_SIGNING_SECRET?: string }, token: string): Promise<WebSession | null> {
  if (!token || !token.startsWith('st1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  const expected = await hmacSha256B64Url(sessionSecret(env), parts[1]);
  if (!safeCompare(parts[2], expected)) return null;

  let raw: any;
  try {
    raw = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch {
    return null;
  }
  const now = Date.now();
  if (typeof raw.exp === 'number' && now > raw.exp) return null;

  const docId = await docIdOf(token);
  const ref = firestore.collection('server_sessions').doc(docId);
  const snap = await ref.get();
  let lastActivity = Number(raw.iat || now);
  if (snap.exists) {
    const d = snap.data() as any;
    if (d.revoked) return null;
    lastActivity = Number(d.lastActivity || lastActivity);
  }
  if (now - lastActivity > SESSION_INACTIVITY_MS) return null;

  const createdAt = Number(raw.iat || now);
  const revokedAfter = await getRevokedAfter(String(raw.uid || ''));
  if (revokedAfter > 0 && createdAt <= revokedAfter) return null;

  if (snap.exists && now - lastActivity > ACTIVITY_PERSIST_THROTTLE_MS) {
    await ref.update({ lastActivity: now }).catch(() => {});
  }

  return {
    userId: String(raw.uid || ''),
    role: String(raw.rol || 'estudante'),
    tenantId: String(raw.tid || 'default'),
    email: String(raw.eml || ''),
    nome: raw.nom ? String(raw.nom) : undefined,
    createdAt,
    lastActivity: now,
    expiresAt: Number(raw.exp || now + SESSION_MAX_LIFETIME_MS),
    must_reset_password: Boolean(raw.mrp),
  };
}

export async function deleteWebSession(token: string): Promise<void> {
  if (!token) return;
  await firestore.collection('server_sessions').doc(await docIdOf(token)).update({ revoked: true }).catch(() => {});
}

/** Invalida todas as sessões do utilizador emitidas até agora. */
export async function revokeAllUserSessions(userId: string): Promise<void> {
  if (!userId) return;
  await firestore.collection('user_revocations').doc(userId).set({ revokedAfter: Date.now(), updatedAt: new Date().toISOString() });
}

// --- Bloqueio de força bruta (5 falhas em 15 min => bloqueio de 15 min) ---------------------------------------

const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60 * 1000;

async function lockId(key: string): Promise<string> {
  return (await sha256Hex(`lock:${key}`)).slice(0, 40);
}

export async function checkLockout(key: string): Promise<{ locked: boolean; remainingMinutes: number }> {
  try {
    const snap = await firestore.collection('auth_lockouts').doc(await lockId(key)).get();
    const until = snap.exists ? Number(snap.data()?.lockedUntil || 0) : 0;
    if (until > Date.now()) return { locked: true, remainingMinutes: Math.max(1, Math.ceil((until - Date.now()) / 60000)) };
  } catch {}
  return { locked: false, remainingMinutes: 0 };
}

export async function recordFailedLogin(key: string): Promise<void> {
  const ref = firestore.collection('auth_lockouts').doc(await lockId(key));
  try {
    await firestore.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref);
      const now = Date.now();
      const d = snap.exists ? (snap.data() as any) : {};
      const fresh = now - Number(d.firstAt || 0) < LOCK_MS;
      const attempts = (fresh ? Number(d.attempts || 0) : 0) + 1;
      tx.set(ref, {
        attempts,
        firstAt: fresh ? Number(d.firstAt) : now,
        lockedUntil: attempts >= MAX_FAILED_LOGINS ? now + LOCK_MS : 0,
      });
    });
  } catch {}
}

export async function clearFailedLogins(key: string): Promise<void> {
  await firestore.collection('auth_lockouts').doc(await lockId(key)).delete().catch(() => {});
}

export function newCsrfToken(): string {
  return `csrf_${randomHex(16)}`;
}
