/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


// Base de dados: Cloudflare D1 (via /api/db). Autenticação: sessão própria (./session).
export { db } from "./db";
export { auth } from "./session";
import { auth } from "./session";

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  if (typeof window !== 'undefined' && path !== 'logs_erros') {
    import('./globalErrorHandler')
      .then(({ reportSystemError }) => {
        reportSystemError(error, {
          origem: 'sistema',
          modulo: 'Firestore',
          acao: `${operationType} ${path || ''}`.trim(),
          tenantId: auth.currentUser?.tenantId || undefined,
          userId: auth.currentUser?.uid || undefined,
          userEmail: auth.currentUser?.email || undefined,
          silent: true,
        });
      })
      .catch(() => {});
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Compatibilidade: antes registava a conta no Firebase Auth. Com autenticação própria a conta existe
 * a partir do documento em `users` (credenciais verificadas pelo servidor), por isso não há nada a registar.
 */
export async function registerUserInFirebaseAuth(email: string, password?: string): Promise<boolean> {
  return !!(email && email.trim() && password && password.trim().length >= 6);
}

// Os dados iniciais (planos, bancos, gateways) vêm da migração migrations/0002_seed.sql.
export async function seedDatabaseIfEmpty() {
  /* no-op: mantido por compatibilidade */
}
