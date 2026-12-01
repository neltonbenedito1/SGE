/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-side subscription expiration & currency resolution guard.
 */

import { getFirestoreInstance } from '../middleware/auth';
import {
  getSubscriptionExpiryDateString,
  isSandboxTenant,
  isTenantSubscriptionExpired,
  type SubscriptionLikeTenant,
} from '../../src/lib/subscriptionUtils';

export class TenantSubscriptionExpiredError extends Error {
  public readonly code = 'subscription_expired';
  public readonly expiryDate: string;

  constructor(expiryDate: string = '') {
    super(
      'Função indisponível: A data de renovação desta instituição expirou. A funcionalidade de solicitação de assistência encontra-se bloqueada até à renovação.'
    );
    this.name = 'TenantSubscriptionExpiredError';
    this.expiryDate = expiryDate;
  }
}

export async function getTenantSubscriptionState(
  tenantId?: string | null
): Promise<{ expired: boolean; expiryDate: string; status: string }> {
  const cleanId = String(tenantId || '').trim();
  if (!cleanId || cleanId === 'global' || cleanId === 'super-admin' || isSandboxTenant({ id: cleanId })) {
    return { expired: false, expiryDate: '', status: 'ativo' };
  }

  try {
    const db = getFirestoreInstance();
    const snap = await db.collection('tenants').doc(cleanId).get();
    if (!snap.exists) {
      return { expired: false, expiryDate: '', status: 'ativo' };
    }
    const data = { id: snap.id, ...(snap.data() as SubscriptionLikeTenant) };
    return {
      expired: isTenantSubscriptionExpired(data),
      expiryDate: getSubscriptionExpiryDateString(data),
      status: String(data.status || 'ativo'),
    };
  } catch (err) {
    console.warn('[SubscriptionGuard] Aviso ao consultar estado do tenant:', err);
    return { expired: false, expiryDate: '', status: 'ativo' };
  }
}

export async function assertTenantSubscriptionNotExpired(tenantId?: string | null): Promise<void> {
  const state = await getTenantSubscriptionState(tenantId);
  if (state.expired) {
    throw new TenantSubscriptionExpiredError(state.expiryDate);
  }
}

export async function getPlatformCurrencyServer(overrideCurrency?: string | null): Promise<string> {
  const cleanOverride = String(overrideCurrency || '').trim().toLowerCase();
  const stripeSupported = new Set(['mzn', 'usd', 'eur', 'zar', 'brl', 'gbp']);
  if (cleanOverride && stripeSupported.has(cleanOverride)) {
    return cleanOverride;
  }

  try {
    const db = getFirestoreInstance();
    const snap = await db.collection('system_config').doc('platform_settings').get();
    if (snap.exists) {
      const configured = String((snap.data() as any)?.currency || '').trim().toLowerCase();
      if (stripeSupported.has(configured)) {
        return configured;
      }
    }
  } catch (err) {
    console.warn('[PlatformSettings] Aviso ao ler moeda global no servidor:', err);
  }

  return 'mzn';
}
