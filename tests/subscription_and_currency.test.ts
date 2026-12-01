import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../src/lib/firebase', () => ({
  db: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(),
  setDoc: vi.fn(),
  writeBatch: vi.fn(() => ({ set: vi.fn(), commit: vi.fn() })),
}));

import {
  isSandboxTenant,
  getTenantDaysRemaining,
  isTenantSubscriptionExpired,
  isTenantExpiringSoon,
  isInstitutionAdminRole,
  calculateNextRenewalDate,
} from '../src/lib/subscriptionUtils';
import {
  EXPIRED_FUNCTION_UNAVAILABLE_MESSAGE,
  ExpiredAccountReadOnlyError,
  setExpiredWriteLock,
  clearExpiredWriteLock,
  isExpiredWriteLocked,
  assertWriteAllowed,
} from '../src/lib/expiredLock';
import {
  SUPPORTED_CURRENCIES,
  DEFAULT_SYSTEM_CURRENCY,
  normalizeCurrencyCode,
  getCurrencyInfo,
  formatSystemCurrency,
  formatCompactSystemCurrency,
} from '../src/lib/currency';
import {
  normalizePaymentStatus,
  resolvePaymentDateString,
  computeSuperAdminMetrics,
} from '../src/lib/superAdminMetrics';

describe('subscriptionUtils', () => {
  const fixedNowMs = Date.UTC(2026, 5, 15, 12, 0, 0); // 2026-06-15T12:00:00Z

  it('detects sandbox tenants by flag or ID prefix', () => {
    expect(isSandboxTenant({ id: 'tenant-abc' })).toBe(false);
    expect(isSandboxTenant({ id: 'sandbox_staff_123' })).toBe(true);
    expect(isSandboxTenant({ id: 'tenant-abc', is_sandbox: true })).toBe(true);
  });

  it('identifies expired accounts accurately and exempts sandbox/deleted/cancelled', () => {
    expect(
      isTenantSubscriptionExpired({ id: 't1', status: 'ativo', data_vencimento: '2026-06-01' }, fixedNowMs)
    ).toBe(true);
    expect(
      isTenantSubscriptionExpired({ id: 't2', status: 'ativo', data_vencimento: '2026-06-15' }, fixedNowMs)
    ).toBe(true);
    expect(
      isTenantSubscriptionExpired({ id: 't3', status: 'ativo', data_renovacao: '2026-07-01' }, fixedNowMs)
    ).toBe(false);
    expect(
      isTenantSubscriptionExpired({ id: 't4', status: 'pendente_pagamento', data_vencimento: '2026-08-01' }, fixedNowMs)
    ).toBe(true);
    expect(
      isTenantSubscriptionExpired({ id: 'sandbox_staff_u1', status: 'pendente_pagamento', data_vencimento: '2025-01-01' }, fixedNowMs)
    ).toBe(false);
    expect(
      isTenantSubscriptionExpired({ id: 't5', status: 'cancelado', data_vencimento: '2025-01-01' }, fixedNowMs)
    ).toBe(false);
    expect(
      isTenantSubscriptionExpired({ id: 't6', status: 'ativo', deleted_at: '2026-06-10', data_vencimento: '2025-01-01' }, fixedNowMs)
    ).toBe(false);
  });

  it('computes days remaining and expiring soon status', () => {
    const activeFuture = { id: 't1', status: 'ativo', data_vencimento: '2026-06-20' };
    const farFuture = { id: 't2', status: 'ativo', data_vencimento: '2026-08-01' };
    const expired = { id: 't3', status: 'ativo', data_vencimento: '2026-06-10' };

    expect(getTenantDaysRemaining(activeFuture, fixedNowMs)).toBe(5);
    expect(isTenantExpiringSoon(activeFuture, 7, fixedNowMs)).toBe(true);
    expect(isTenantExpiringSoon(farFuture, 7, fixedNowMs)).toBe(false);
    expect(isTenantExpiringSoon(expired, 7, fixedNowMs)).toBe(false);
  });

  it('recognizes institution admin roles case-insensitively', () => {
    expect(isInstitutionAdminRole('admin')).toBe(true);
    expect(isInstitutionAdminRole('Administrador')).toBe(true);
    expect(isInstitutionAdminRole('tenant_admin')).toBe(true);
    expect(isInstitutionAdminRole('docente')).toBe(false);
    expect(isInstitutionAdminRole('estudante')).toBe(false);
    expect(isInstitutionAdminRole('secretaria')).toBe(false);
  });

  it('calculates next renewal date from future expiry or current date when expired', () => {
    expect(calculateNextRenewalDate('2026-07-10', 1, fixedNowMs)).toBe('2026-08-10');
    expect(calculateNextRenewalDate('2026-05-01', 1, fixedNowMs)).toBe('2026-07-15');
    expect(calculateNextRenewalDate(undefined, 3, fixedNowMs)).toBe('2026-09-15');
  });
});

describe('expiredLock guard', () => {
  beforeEach(() => {
    clearExpiredWriteLock();
  });

  it('allows writes when unlocked and blocks tenant collections when locked', () => {
    expect(isExpiredWriteLocked('estudantes')).toBe(false);
    expect(() => assertWriteAllowed('estudantes')).not.toThrow();

    const blockedCallback = vi.fn();
    setExpiredWriteLock(true, 'tenant-expired', blockedCallback);

    expect(isExpiredWriteLocked('estudantes')).toBe(true);
    expect(isExpiredWriteLocked('escolas/esc-1')).toBe(true);
    expect(isExpiredWriteLocked('user_preferences/u1')).toBe(false);
    expect(isExpiredWriteLocked('system_config/platform_settings')).toBe(false);

    expect(() => assertWriteAllowed('estudantes')).toThrow(ExpiredAccountReadOnlyError);
    expect(blockedCallback).toHaveBeenCalledTimes(1);
    expect(blockedCallback).toHaveBeenCalledWith(EXPIRED_FUNCTION_UNAVAILABLE_MESSAGE);

    clearExpiredWriteLock();
    expect(isExpiredWriteLocked('estudantes')).toBe(false);
  });
});

describe('currency utilities', () => {
  it('normalizes supported currencies and falls back to MZN', () => {
    expect(DEFAULT_SYSTEM_CURRENCY).toBe('MZN');
    expect(SUPPORTED_CURRENCIES.map((c) => c.code)).toEqual(['MZN', 'USD', 'EUR', 'ZAR', 'BRL', 'AOA', 'GBP']);
    expect(normalizeCurrencyCode('usd')).toBe('USD');
    expect(normalizeCurrencyCode(' eur ')).toBe('EUR');
    expect(normalizeCurrencyCode('XYZ')).toBe('MZN');
    expect(normalizeCurrencyCode(null)).toBe('MZN');
  });

  it('returns accurate currency metadata and formats full and compact amounts', () => {
    expect(getCurrencyInfo('AOA').stripeSupported).toBe(false);
    expect(getCurrencyInfo('USD').symbol).toBe('$');

    const formattedUsd = formatSystemCurrency(1500.5, 'USD');
    expect(formattedUsd).toContain('1,500.50');
    expect(formattedUsd).toContain('$');

    const formattedEur = formatSystemCurrency(250, 'EUR');
    expect(formattedEur).toContain('250');

    expect(formatCompactSystemCurrency(0, 'USD')).toBe('0 USD');
    expect(formatCompactSystemCurrency(450, 'EUR')).toBe('450 EUR');
    expect(formatCompactSystemCurrency(12500, 'ZAR')).toBe('12.5k ZAR');
  });
});

describe('superAdminMetrics', () => {
  const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0); // June 2026

  it('normalizes payment statuses case-insensitively and prioritizes data_pagamento for paid items', () => {
    expect(normalizePaymentStatus('pago')).toBe('pago');
    expect(normalizePaymentStatus('Pago')).toBe('pago');
    expect(normalizePaymentStatus('paid')).toBe('pago');
    expect(normalizePaymentStatus('liquidado')).toBe('pago');
    expect(normalizePaymentStatus('Pendente')).toBe('pendente');
    expect(normalizePaymentStatus('ATRASADO')).toBe('atrasado');

    expect(
      resolvePaymentDateString({
        id: 'p1',
        tenant_id: 't1',
        valor: 100,
        data_vencimento: '2026-05-01',
        data_pagamento: '2026-06-05',
        status: 'pago',
        metodo: 'Stripe',
      } as any)
    ).toBe('2026-06-05');

    expect(
      resolvePaymentDateString({
        id: 'p2',
        tenant_id: 't1',
        valor: 100,
        data_vencimento: '2026-06-25',
        status: 'Pendente',
        metodo: 'M-Pesa',
      } as any)
    ).toBe('2026-06-25');
  });

  it('filters orphans, sandbox, inactive schools, cancelled students, and aggregates accurate revenue', () => {
    const tenants: any[] = [
      { id: 't-active', nome: 'Colégio A', status: 'ativo', data_vencimento: '2026-08-01' },
      { id: 't-expiring', nome: 'Instituto B', status: 'ativo', data_vencimento: '2026-06-18' },
      { id: 't-expired', nome: 'Escola C', status: 'ativo', data_vencimento: '2026-06-01' },
      { id: 't-deleted', nome: 'Excluída D', status: 'ativo', deleted_at: '2026-05-10', data_vencimento: '2026-08-01' },
      { id: 'sandbox_staff_1', nome: 'Sandbox', status: 'ativo', is_sandbox: true, data_vencimento: '2025-01-01' },
    ];

    const escolasDocs: any[] = [
      { id: 'e1', tenant_id: 't-active', ativo: true },
      { id: 'e2', tenant_id: 't-active', ativo: false }, // inactive
      { id: 'e3', tenant_id: 't-deleted', ativo: true }, // orphan of deleted tenant
      { id: 'e4', tenant_id: 'sandbox_staff_1', ativo: true }, // sandbox
      { id: 'e5', tenant_id: 't-expiring' }, // valid
    ];

    const estudantesDocs: any[] = [
      { id: 's1', tenant_id: 't-active', status: 'Ativo' },
      { id: 's2', tenant_id: 't-active', status: 'cancelado' }, // cancelled
      { id: 's3', tenant_id: 't-expired', deleted_at: '2026-05-20' }, // deleted
      { id: 's4', tenant_id: 't-deleted', status: 'Ativo' }, // orphan
      { id: 's5', tenant_id: 't-expired', status: 'Ativo' }, // valid (still belongs to existing expired tenant)
    ];

    const usersDocs: any[] = [
      { id: 'u1', tipo: 'super_admin', tenant_id: 'super-admin' }, // global preserved
      { id: 'u2', tipo: 'suporte', tenant_id: 'global' }, // global preserved
      { id: 'u3', tipo: 'admin', tenant_id: 't-active' },
      { id: 'u4', tipo: 'docente', tenant_id: 't-deleted' }, // orphan excluded
      { id: 'u5', tipo: 'estudante', tenant_id: 'sandbox_staff_1', is_sandbox: true }, // sandbox excluded
    ];

    const payments: any[] = [
      { id: 'p1', tenant_id: 't-active', valor: 5000, status: 'pago', data_vencimento: '2026-05-20', data_pagamento: '2026-06-02', metodo: 'Stripe' },
      { id: 'p2', tenant_id: 't-expiring', valor: 3000, status: 'Pago', data_vencimento: '2026-05-10', metodo: 'M-Pesa' },
      { id: 'p3', tenant_id: 't-expired', valor: 2000, status: 'Pendente', data_vencimento: '2026-06-01', metodo: 'Transferência' },
      { id: 'p4', tenant_id: 't-expired', valor: 1500, status: 'atrasado', data_vencimento: '2026-05-01', metodo: 'Transferência' },
      { id: 'p5', tenant_id: 't-deleted', valor: 99000, status: 'Pago', data_vencimento: '2026-06-01', metodo: 'Stripe' }, // orphan excluded
      { id: 'p6', tenant_id: 'sandbox_staff_1', valor: 88000, status: 'Pago', data_vencimento: '2026-06-01', metodo: 'Stripe' }, // sandbox excluded
    ];

    const metrics = computeSuperAdminMetrics({
      tenants,
      payments,
      escolasDocs,
      usersDocs,
      estudantesDocs,
      hasTenantsLoaded: true,
      nowMs,
    });

    expect(metrics.productionTenants.map((t) => t.id)).toEqual(['t-active', 't-expiring', 't-expired']);
    expect(metrics.activeTenantsCount).toBe(2); // t-active + t-expiring (not yet expired)
    expect(metrics.expiredTenantsCount).toBe(1); // t-expired
    expect(metrics.expiringSoonTenantsCount).toBe(1); // t-expiring
    expect(metrics.attentionTenantsCount).toBe(2); // t-expiring + t-expired
    expect(metrics.sortedTenantsByExpiry.map((x) => x.tenant.id)).toEqual(['t-expired', 't-expiring', 't-active']);

    expect(metrics.escolasCount).toBe(2);
    expect(metrics.estudantesCount).toBe(2);
    expect(metrics.usersCount).toBe(3);

    expect(metrics.totalRevenue).toBe(8000);
    expect(metrics.paidCount).toBe(2);
    expect(metrics.totalPending).toBe(2000);
    expect(metrics.pendingCount).toBe(1);
    expect(metrics.totalOverdue).toBe(1500);
    expect(metrics.overdueCount).toBe(1);

    const juneBucket = metrics.monthlyRevenueData.find((m) => m.key === '2026-06');
    const mayBucket = metrics.monthlyRevenueData.find((m) => m.key === '2026-05');
    expect(juneBucket?.total).toBe(5000);
    expect(mayBucket?.total).toBe(3000);
  });
});
