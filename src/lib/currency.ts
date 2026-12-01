/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * System-wide currency configuration, Firestore real-time sync, React hook,
 * and formatting helpers for SGE Multi-Tenant SaaS.
 */

import { useEffect, useState } from 'react';
import { collection, doc, getDocs, limit, onSnapshot, query, setDoc, writeBatch } from 'firebase/firestore';
import { db } from './firebase';

export type SupportedCurrencyCode = 'MZN' | 'USD' | 'EUR' | 'ZAR' | 'BRL' | 'AOA' | 'GBP';

export interface CurrencyDefinition {
  code: SupportedCurrencyCode;
  name: string;
  symbol: string;
  locale: string;
  stripeSupported: boolean;
}

export const SUPPORTED_CURRENCIES: CurrencyDefinition[] = [
  { code: 'MZN', name: 'Metical Moçambicano', symbol: 'MT', locale: 'pt-MZ', stripeSupported: true },
  { code: 'USD', name: 'Dólar Americano', symbol: '$', locale: 'en-US', stripeSupported: true },
  { code: 'EUR', name: 'Euro', symbol: '€', locale: 'pt-PT', stripeSupported: true },
  { code: 'ZAR', name: 'Rand Sul-Africano', symbol: 'R', locale: 'en-ZA', stripeSupported: true },
  { code: 'BRL', name: 'Real Brasileiro', symbol: 'R$', locale: 'pt-BR', stripeSupported: true },
  { code: 'AOA', name: 'Kwanza Angolano', symbol: 'Kz', locale: 'pt-AO', stripeSupported: false },
  { code: 'GBP', name: 'Libra Esterlina', symbol: '£', locale: 'en-GB', stripeSupported: true },
];

export const DEFAULT_SYSTEM_CURRENCY: SupportedCurrencyCode = 'MZN';
const STORAGE_KEY = 'sysedu_system_currency';
const CURRENCY_EVENT = 'sysedu:currency_changed';

let currentSystemCurrency: SupportedCurrencyCode = (() => {
  if (typeof window !== 'undefined') {
    try {
      const cached = window.localStorage.getItem(STORAGE_KEY);
      if (cached) return normalizeCurrencyCode(cached);
    } catch {
      // ignore storage restrictions
    }
  }
  return DEFAULT_SYSTEM_CURRENCY;
})();

const listeners = new Set<(code: SupportedCurrencyCode) => void>();
let firestoreUnsubscribe: (() => void) | null = null;

export function normalizeCurrencyCode(code?: string | null): SupportedCurrencyCode {
  const clean = String(code || '').trim().toUpperCase();
  const match = SUPPORTED_CURRENCIES.find((c) => c.code === clean);
  return match ? match.code : DEFAULT_SYSTEM_CURRENCY;
}

export function getCurrencyInfo(code?: string | null): CurrencyDefinition {
  const normalized = normalizeCurrencyCode(code);
  return SUPPORTED_CURRENCIES.find((c) => c.code === normalized) || SUPPORTED_CURRENCIES[0];
}

export function getSystemCurrencyCode(): SupportedCurrencyCode {
  return currentSystemCurrency;
}

function setCachedSystemCurrency(nextCode: SupportedCurrencyCode): void {
  const normalized = normalizeCurrencyCode(nextCode);
  const changed = normalized !== currentSystemCurrency;
  currentSystemCurrency = normalized;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
      if (changed) {
        window.dispatchEvent(new CustomEvent(CURRENCY_EVENT, { detail: { currency: normalized } }));
      }
    } catch {
      // ignore storage errors
    }
  }
  listeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeSystemCurrency(): () => void {
  if (!firestoreUnsubscribe) {
    try {
      const ref = doc(db, 'system_config', 'platform_settings');
      firestoreUnsubscribe = onSnapshot(
        ref,
        (snap) => {
          if (snap.exists()) {
            const data = snap.data() as Record<string, any>;
            if (data?.currency) {
              setCachedSystemCurrency(normalizeCurrencyCode(data.currency));
            }
          }
        },
        (err) => {
          console.warn('[Currency] Aviso na subscrição de moeda global:', err?.message || err);
        }
      );
    } catch (err) {
      console.warn('[Currency] Não foi possível subscrever moeda global:', err);
    }
  }

  return () => {
    // Keep singleton listener active across view transitions
  };
}

export function useSystemCurrency(): SupportedCurrencyCode {
  const [currency, setCurrency] = useState<SupportedCurrencyCode>(() => getSystemCurrencyCode());

  useEffect(() => {
    subscribeSystemCurrency();
    setCurrency(getSystemCurrencyCode());

    const listener = (next: SupportedCurrencyCode) => setCurrency(next);
    listeners.add(listener);

    const onDomEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.currency) {
        setCurrency(normalizeCurrencyCode(detail.currency));
      }
    };

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY && ev.newValue) {
        setCurrency(normalizeCurrencyCode(ev.newValue));
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(CURRENCY_EVENT, onDomEvent);
      window.addEventListener('storage', onStorage);
    }

    return () => {
      listeners.delete(listener);
      if (typeof window !== 'undefined') {
        window.removeEventListener(CURRENCY_EVENT, onDomEvent);
        window.removeEventListener('storage', onStorage);
      }
    };
  }, []);

  return currency;
}

export function formatSystemCurrency(
  amount: number | string | null | undefined,
  currencyOverride?: string | null
): string {
  const numeric = Number(amount ?? 0);
  const safeValue = Number.isFinite(numeric) ? numeric : 0;
  const info = getCurrencyInfo(currencyOverride || currentSystemCurrency);

  try {
    return safeValue.toLocaleString(info.locale, {
      style: 'currency',
      currency: info.code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  } catch {
    return `${safeValue.toLocaleString('pt-MZ', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ${info.code}`;
  }
}

export function formatCompactSystemCurrency(
  amount: number | string | null | undefined,
  currencyOverride?: string | null
): string {
  const numeric = Number(amount ?? 0);
  const safeValue = Number.isFinite(numeric) ? numeric : 0;
  const info = getCurrencyInfo(currencyOverride || currentSystemCurrency);
  if (safeValue <= 0) return `0 ${info.code}`;
  if (safeValue >= 1000) return `${(safeValue / 1000).toFixed(1)}k ${info.code}`;
  return `${Math.round(safeValue)} ${info.code}`;
}

export async function saveSystemCurrency(
  currency: SupportedCurrencyCode,
  updatedBy: string = 'super_admin',
  syncAllTenants: boolean = true
): Promise<{ updatedTenantConfigs: number }> {
  const normalized = normalizeCurrencyCode(currency);
  const nowIso = new Date().toISOString();

  await setDoc(
    doc(db, 'system_config', 'platform_settings'),
    {
      currency: normalized,
      updated_at: nowIso,
      updated_by: updatedBy,
    },
    { merge: true }
  );

  setCachedSystemCurrency(normalized);

  let updatedTenantConfigs = 0;
  if (syncAllTenants) {
    try {
      const cfgSnap = await getDocs(query(collection(db, 'configuracoes'), limit(1000)));
      const docs = cfgSnap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        const slice = docs.slice(i, i + 400);
        slice.forEach((d) => {
          batch.set(
            d.ref,
            {
              moeda_padrao: normalized,
              updated_at: nowIso,
            },
            { merge: true }
          );
          updatedTenantConfigs++;
        });
        await batch.commit();
      }
    } catch (err) {
      console.warn('[Currency] Aviso ao propagar moeda para configuracoes:', err);
    }

    // Also update super_admin gateways & local configs if stored in localStorage
    if (typeof window !== 'undefined') {
      try {
        const rawLocalDb = window.localStorage.getItem('sysedu_local_db');
        if (rawLocalDb) {
          const parsed = JSON.parse(rawLocalDb);
          if (Array.isArray(parsed?.configs)) {
            parsed.configs = parsed.configs.map((c: any) => ({ ...c, moeda_padrao: normalized }));
            window.localStorage.setItem('sysedu_local_db', JSON.stringify(parsed));
          }
        }
      } catch {
        // ignore localStorage fallback
      }
    }
  }

  return { updatedTenantConfigs };
}
