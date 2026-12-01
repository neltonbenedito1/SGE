/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Client-side runtime write/delete guard for expired institution accounts.
 */

export const EXPIRED_FUNCTION_UNAVAILABLE_MESSAGE =
  'Função indisponível: A data de renovação desta instituição expirou. Os privilégios de gravação e eliminação estão bloqueados até à renovação.';

export class ExpiredAccountReadOnlyError extends Error {
  public readonly code = 'subscription_expired';

  constructor(message: string = EXPIRED_FUNCTION_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'ExpiredAccountReadOnlyError';
  }
}

interface ExpiredLockState {
  locked: boolean;
  tenantId: string | null;
  onBlocked?: (message: string) => void;
  lastNotifiedAt: number;
}

const lockState: ExpiredLockState = {
  locked: false,
  tenantId: null,
  onBlocked: undefined,
  lastNotifiedAt: 0,
};

const ALLOWED_PATHS_WHILE_EXPIRED = new Set(['user_preferences', 'system_config']);

export function setExpiredWriteLock(
  locked: boolean,
  tenantId?: string | null,
  onBlocked?: (message: string) => void
): void {
  lockState.locked = Boolean(locked);
  lockState.tenantId = tenantId || null;
  lockState.onBlocked = locked ? onBlocked : undefined;
}

export function clearExpiredWriteLock(): void {
  lockState.locked = false;
  lockState.tenantId = null;
  lockState.onBlocked = undefined;
}

export function isExpiredWriteLocked(path?: string): boolean {
  if (!lockState.locked) return false;
  if (path) {
    const rootCollection = String(path).split('/').filter(Boolean)[0] || '';
    if (ALLOWED_PATHS_WHILE_EXPIRED.has(rootCollection)) {
      return false;
    }
  }
  return true;
}

export function notifyExpiredFunctionUnavailable(customMessage?: string): void {
  const now = Date.now();
  const msg = customMessage || EXPIRED_FUNCTION_UNAVAILABLE_MESSAGE;
  // Throttle duplicate notifications within 350ms
  if (now - lockState.lastNotifiedAt > 350) {
    lockState.lastNotifiedAt = now;
    if (lockState.onBlocked) {
      lockState.onBlocked(msg);
    }
  }
}

export function assertWriteAllowed(path?: string): void {
  if (isExpiredWriteLocked(path)) {
    notifyExpiredFunctionUnavailable();
    throw new ExpiredAccountReadOnlyError();
  }
}
