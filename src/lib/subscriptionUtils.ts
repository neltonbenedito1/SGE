/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure subscription & expiration helpers shared across Frontend and Backend.
 */

export interface SubscriptionLikeTenant {
  id?: string;
  status?: string;
  data_vencimento?: string | null;
  data_renovacao?: string | null;
  is_sandbox?: boolean;
  deleted_at?: string | null;
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export function isSandboxTenant(tenant?: SubscriptionLikeTenant | null): boolean {
  if (!tenant) return false;
  if (tenant.is_sandbox === true) return true;
  const id = String(tenant.id || '').trim();
  return id.startsWith('sandbox_staff_');
}

export function getSubscriptionExpiryDateString(tenant?: SubscriptionLikeTenant | null): string {
  if (!tenant) return '';
  const raw = tenant.data_vencimento || tenant.data_renovacao || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function parseDateEndOfDayMs(dateStr: string): number | null {
  if (!dateStr) return null;
  // Support YYYY-MM-DD consistently using UTC midnight (matches SuperAdminPortal date comparison)
  const parsed = new Date(dateStr).getTime();
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

/**
 * Computes remaining days until expiration (`daysLeft <= 0` means expired,
 * matching SuperAdminPortal's "Expirada" badge semantics).
 */
export function getTenantDaysRemaining(
  tenant?: SubscriptionLikeTenant | null,
  nowMs: number = Date.now()
): number | null {
  if (!tenant || isSandboxTenant(tenant)) return null;
  const dateStr = getSubscriptionExpiryDateString(tenant);
  const targetMs = parseDateEndOfDayMs(dateStr);
  if (targetMs === null) return null;
  return Math.ceil((targetMs - nowMs) / MS_PER_DAY);
}

/**
 * Returns true if an institution account's subscription has expired (past due date
 * or explicitly marked pendente_pagamento). Excludes sandbox test tenants.
 */
export function isTenantSubscriptionExpired(
  tenant?: SubscriptionLikeTenant | null,
  nowMs: number = Date.now()
): boolean {
  if (!tenant || isSandboxTenant(tenant)) return false;
  if (tenant.deleted_at || tenant.status === 'cancelado') return false;
  if (tenant.status === 'pendente_pagamento') return true;
  const daysLeft = getTenantDaysRemaining(tenant, nowMs);
  if (daysLeft === null) return false;
  return daysLeft <= 0;
}

export function isTenantExpiringSoon(
  tenant?: SubscriptionLikeTenant | null,
  withinDays: number = 7,
  nowMs: number = Date.now()
): boolean {
  if (!tenant || isSandboxTenant(tenant)) return false;
  if (isTenantSubscriptionExpired(tenant, nowMs)) return false;
  const daysLeft = getTenantDaysRemaining(tenant, nowMs);
  if (daysLeft === null) return false;
  return daysLeft > 0 && daysLeft <= withinDays;
}

export function isInstitutionAdminRole(role?: string | null): boolean {
  const norm = String(role || '').toLowerCase().trim();
  return norm === 'admin' || norm === 'administrador' || norm === 'tenant_admin';
}

export function calculateNextRenewalDate(
  currentExpiryStr?: string | null,
  months: number = 1,
  nowMs: number = Date.now()
): string {
  const parsedCurrent = currentExpiryStr ? parseDateEndOfDayMs(currentExpiryStr.trim()) : null;
  const baseMs = parsedCurrent !== null && parsedCurrent > nowMs ? parsedCurrent : nowMs;
  const baseDate = new Date(baseMs);
  baseDate.setUTCMonth(baseDate.getUTCMonth() + Math.max(1, months));
  return baseDate.toISOString().split('T')[0];
}
