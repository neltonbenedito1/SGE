/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Segredo de assinatura das sessões.
 * Preferência: o segredo `SESSION_SIGNING_SECRET` do Worker. Se não estiver definido (ou for curto), é gerado
 * uma única vez e guardado numa coleção só de servidor (`_server_secrets`, sem acesso por /api/db), para que
 * o sistema funcione em vez de recusar todos os logins. Definir o segredo no Worker volta a ter prioridade.
 */

import { firestore } from '../../server/db/store';
import { randomHex } from './webCrypto';

export const MIN_SECRET_LENGTH = 32;

export type SecretSource = 'worker' | 'database';

let cached: string | null = null;

export async function ensureSessionSecret(env: { SESSION_SIGNING_SECRET?: string }): Promise<SecretSource> {
  const configured = env.SESSION_SIGNING_SECRET;
  if (configured && configured.length >= MIN_SECRET_LENGTH && configured !== cached) return 'worker';

  if (!cached) {
    const ref = firestore.collection('_server_secrets').doc('session_signing');
    cached = await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap.exists ? String(snap.data()?.value || '') : '';
      if (existing.length >= MIN_SECRET_LENGTH) return existing;
      const created = randomHex(32);
      tx.set(ref, { value: created, createdAt: new Date().toISOString() });
      return created;
    });
  }
  env.SESSION_SIGNING_SECRET = cached;
  return 'database';
}

export function __resetSessionSecretForTests() { cached = null; }
