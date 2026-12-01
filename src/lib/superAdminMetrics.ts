/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Accurate real-time KPI & revenue computation helpers for SuperAdminDashboard
 * and SuperAdminFinancePanel. Prevents orphan/cancelled/sandbox records from
 * skewing counts and fixes case-sensitive status & date-key bugs.
 */

import { isProductionTenantRecord } from './portalNavigation';
import { getTenantDaysRemaining, isTenantExpiringSoon, isTenantSubscriptionExpired } from './subscriptionUtils';
import type { Pagamento, Tenant } from '../types';

export interface ScopedDocRecord {
  id: string;
  tenant_id?: string;
  tenantId?: string;
  deleted_at?: string | null;
  ativo?: boolean;
  status?: string;
  tipo?: string;
  role?: string;
  is_sandbox?: boolean;
}

export type NormalizedPaymentStatus = 'pago' | 'pendente' | 'atrasado' | 'cancelado' | 'outro';

export function normalizePaymentStatus(status?: string | null): NormalizedPaymentStatus {
  const norm = String(status || '').trim().toLowerCase();
  if (norm === 'pago' || norm === 'paid' || norm === 'liquidado') return 'pago';
  if (norm === 'pendente' || norm === 'pending' || norm === 'aguardando') return 'pendente';
  if (norm === 'atrasado' || norm === 'overdue' || norm === 'em_mora' || norm === 'vencido') return 'atrasado';
  if (norm === 'cancelado' || norm === 'canceled') return 'cancelado';
  return 'outro';
}

function getRecordTenantId(docData?: ScopedDocRecord | null): string {
  if (!docData) return '';
  return String(docData.tenant_id || docData.tenantId || '').trim();
}

function isSandboxScoped(docData?: ScopedDocRecord | null): boolean {
  if (!docData) return false;
  if (docData.is_sandbox === true) return true;
  const tid = getRecordTenantId(docData);
  return tid.startsWith('sandbox_staff_');
}

export function isValidProductionSchoolDoc(
  docData: ScopedDocRecord,
  productionTenantIds: Set<string>,
  hasTenantsLoaded: boolean
): boolean {
  if (!docData || docData.deleted_at) return false;
  if (docData.ativo === false) return false;
  if (isSandboxScoped(docData)) return false;
  const tid = getRecordTenantId(docData);
  if (hasTenantsLoaded) {
    return Boolean(tid) && productionTenantIds.has(tid);
  }
  return true;
}

export function isValidProductionStudentDoc(
  docData: ScopedDocRecord,
  productionTenantIds: Set<string>,
  hasTenantsLoaded: boolean
): boolean {
  if (!docData || docData.deleted_at) return false;
  if (docData.ativo === false) return false;
  const status = String(docData.status || '').trim().toLowerCase();
  if (status === 'cancelado' || status === 'desistente' || status === 'eliminado' || status === 'inativo') {
    return false;
  }
  if (isSandboxScoped(docData)) return false;
  const tid = getRecordTenantId(docData);
  if (hasTenantsLoaded) {
    return Boolean(tid) && productionTenantIds.has(tid);
  }
  return true;
}

export function isValidProductionUserDoc(
  docData: ScopedDocRecord,
  productionTenantIds: Set<string>,
  hasTenantsLoaded: boolean
): boolean {
  if (!docData || docData.deleted_at) return false;
  if (docData.ativo === false) return false;
  if (isSandboxScoped(docData)) return false;
  const role = String(docData.tipo || docData.role || '').trim().toLowerCase();
  // Keep global support/super_admin accounts, otherwise require valid production tenant ownership
  if (role === 'super_admin' || role === 'suporte') return true;
  const tid = getRecordTenantId(docData);
  if (hasTenantsLoaded) {
    return Boolean(tid) && productionTenantIds.has(tid);
  }
  return true;
}

export function isValidProductionPaymentDoc(
  paymentData: Pagamento & { tenantId?: string; deleted_at?: string | null; is_sandbox?: boolean },
  productionTenantIds: Set<string>,
  hasTenantsLoaded: boolean
): boolean {
  if (!paymentData || paymentData.deleted_at) return false;
  if (paymentData.is_sandbox === true) return false;
  const tid = String(paymentData.tenant_id || paymentData.tenantId || '').trim();
  if (tid.startsWith('sandbox_staff_')) return false;
  if (hasTenantsLoaded) {
    return Boolean(tid) && productionTenantIds.has(tid);
  }
  return true;
}

export function resolvePaymentDateString(p: Pagamento & { created_at?: string; data?: string }): string {
  const status = normalizePaymentStatus(p.status);
  if (status === 'pago' && p.data_pagamento) {
    return String(p.data_pagamento).trim();
  }
  return String(p.data_vencimento || p.data_pagamento || p.created_at || p.data || '').trim();
}

export interface SuperAdminDashboardMetrics {
  productionTenants: Tenant[];
  activeTenantsCount: number;
  suspendedTenantsCount: number;
  expiredTenantsCount: number;
  expiringSoonTenantsCount: number;
  attentionTenantsCount: number;
  sortedTenantsByExpiry: Array<{ tenant: Tenant; daysLeft: number | null; isExpired: boolean; isCritical: boolean }>;
  escolasCount: number;
  estudantesCount: number;
  usersCount: number;
  totalRevenue: number;
  paidCount: number;
  totalPending: number;
  pendingCount: number;
  totalOverdue: number;
  overdueCount: number;
  monthlyRevenueData: Array<{ key: string; label: string; total: number; count: number }>;
}

export function computeSuperAdminMetrics(params: {
  tenants: Tenant[];
  payments: Array<Pagamento & { tenantId?: string; deleted_at?: string | null; is_sandbox?: boolean; created_at?: string; data?: string }>;
  escolasDocs: ScopedDocRecord[];
  usersDocs: ScopedDocRecord[];
  estudantesDocs: ScopedDocRecord[];
  hasTenantsLoaded: boolean;
  nowMs?: number;
}): SuperAdminDashboardMetrics {
  const nowMs = params.nowMs ?? Date.now();
  const productionTenants = params.tenants.filter((t) => isProductionTenantRecord(t as any));
  const productionTenantIds = new Set(productionTenants.map((t) => t.id));

  let activeTenantsCount = 0;
  let suspendedTenantsCount = 0;
  let expiredTenantsCount = 0;
  let expiringSoonTenantsCount = 0;
  let attentionTenantsCount = 0;

  const sortedTenantsByExpiry: Array<{ tenant: Tenant; daysLeft: number | null; isExpired: boolean; isCritical: boolean }> = [];

  for (const t of productionTenants) {
    const expired = isTenantSubscriptionExpired(t, nowMs);
    const expiringSoon = isTenantExpiringSoon(t, 7, nowMs);
    const daysLeft = getTenantDaysRemaining(t, nowMs);

    if (t.status === 'ativo' && !expired) {
      activeTenantsCount++;
    }
    if (t.status === 'suspenso') {
      suspendedTenantsCount++;
    }
    if (expired) {
      expiredTenantsCount++;
    }
    if (expiringSoon) {
      expiringSoonTenantsCount++;
    }
    if (t.status === 'suspenso' || t.status === 'pendente_pagamento' || expired || expiringSoon) {
      attentionTenantsCount++;
    }

    sortedTenantsByExpiry.push({
      tenant: t,
      daysLeft,
      isExpired: expired,
      isCritical: expired || (daysLeft !== null && daysLeft <= 7),
    });
  }

  sortedTenantsByExpiry.sort((a, b) => {
    const da = a.daysLeft ?? Number.MAX_SAFE_INTEGER;
    const db = b.daysLeft ?? Number.MAX_SAFE_INTEGER;
    return da - db;
  });

  const escolasCount = params.escolasDocs.filter((d) =>
    isValidProductionSchoolDoc(d, productionTenantIds, params.hasTenantsLoaded)
  ).length;

  const estudantesCount = params.estudantesDocs.filter((d) =>
    isValidProductionStudentDoc(d, productionTenantIds, params.hasTenantsLoaded)
  ).length;

  const usersCount = params.usersDocs.filter((d) =>
    isValidProductionUserDoc(d, productionTenantIds, params.hasTenantsLoaded)
  ).length;

  const validPayments = params.payments.filter((p) =>
    isValidProductionPaymentDoc(p, productionTenantIds, params.hasTenantsLoaded)
  );

  let totalRevenue = 0;
  let paidCount = 0;
  let totalPending = 0;
  let pendingCount = 0;
  let totalOverdue = 0;
  let overdueCount = 0;

  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const nowDate = new Date(nowMs);
  const monthlyMap: Record<string, { total: number; count: number }> = {};
  const monthlyOrder: Array<{ key: string; label: string }> = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = monthNames[d.getMonth()];
    monthlyOrder.push({ key, label });
    monthlyMap[key] = { total: 0, count: 0 };
  }

  for (const p of validPayments) {
    const amount = Number(p.valor) || 0;
    const st = normalizePaymentStatus(p.status);
    if (st === 'pago') {
      totalRevenue += amount;
      paidCount++;
      const dateStr = resolvePaymentDateString(p);
      if (dateStr.length >= 7) {
        const pKey = dateStr.substring(0, 7);
        if (monthlyMap[pKey]) {
          monthlyMap[pKey].total += amount;
          monthlyMap[pKey].count += 1;
        }
      }
    } else if (st === 'pendente') {
      totalPending += amount;
      pendingCount++;
    } else if (st === 'atrasado') {
      totalOverdue += amount;
      overdueCount++;
    }
  }

  const monthlyRevenueData = monthlyOrder.map((m) => ({
    key: m.key,
    label: m.label,
    total: monthlyMap[m.key]?.total || 0,
    count: monthlyMap[m.key]?.count || 0,
  }));

  return {
    productionTenants,
    activeTenantsCount,
    suspendedTenantsCount,
    expiredTenantsCount,
    expiringSoonTenantsCount,
    attentionTenantsCount,
    sortedTenantsByExpiry,
    escolasCount,
    estudantesCount,
    usersCount,
    totalRevenue,
    paidCount,
    totalPending,
    pendingCount,
    totalOverdue,
    overdueCount,
    monthlyRevenueData,
  };
}
