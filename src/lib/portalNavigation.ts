/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure navigation, tab normalization, and production-tenant filtering helpers
 * shared across App.tsx, SuperAdminPortal.tsx, and TenantPortal.tsx.
 */

import type { Tenant } from '../types';

export const VALID_TENANT_TABS = new Set<string>([
  'dashboard',
  'analytics',
  'atividades',
  'analise_administrativa',
  'provincias',
  'salas',
  'escolas',
  'docentes',
  'estudantes',
  'turmas',
  'disciplinas',
  'classes_escolares',
  'calendario',
  'plano_aulas',
  'pauta_geral',
  'pautas',
  'processos',
  'assiduidade',
  'biblioteca',
  'usuarios',
  'notificacoes',
  'permissoes_globais',
  'configuracao',
  'faq_public',
  'support_portal',
]);

export const ASSISTANT_TABS = new Set<string>([
  'assistant_overview',
  'assistant_team',
  'assistant_ai',
  'assistant_tickets',
  'assistant_distribution',
  'assistant_analytics',
  'sandbox_test',
]);

export const FAQ_TABS = new Set<string>([
  'faq_overview',
  'faq_questions',
  'faq_categories',
  'faq_articles',
  'faq_publishing',
]);

export const SUPERADMIN_CORE_TABS = new Set<string>([
  'dashboard',
  'tenants',
  'plans',
  'payments',
  'logs',
  'logs_instituicoes',
  'configuracoes_gerais',
  'smtp',
  'notificacoes_config',
  'seder_administracao',
  'observabilidade',
]);

export function normalizeTenantTab(tab?: string | null): string {
  const clean = typeof tab === 'string' ? tab.trim() : '';
  if (clean && VALID_TENANT_TABS.has(clean)) {
    return clean;
  }
  return 'dashboard';
}

export function normalizeSuperAdminTab(
  tab?: string | null,
  options?: { isSupportStaffOnly?: boolean; canManageFaq?: boolean }
): string {
  const clean = typeof tab === 'string' ? tab.trim() : '';
  const isSupportOnly = Boolean(options?.isSupportStaffOnly);
  const canManageFaq = Boolean(options?.canManageFaq);

  if (isSupportOnly) {
    if (clean && ASSISTANT_TABS.has(clean)) return clean;
    if (clean && canManageFaq && FAQ_TABS.has(clean)) return clean;
    return 'assistant_overview';
  }

  if (
    clean &&
    (SUPERADMIN_CORE_TABS.has(clean) || ASSISTANT_TABS.has(clean) || FAQ_TABS.has(clean))
  ) {
    return clean;
  }
  return 'dashboard';
}

export function isProductionTenantRecord(
  t: (Partial<Tenant> & { is_sandbox?: boolean }) | null | undefined
): boolean {
  if (!t) return false;
  if (t.is_sandbox === true) return false;
  if (t.deleted_at) return false;
  if (t.status === 'cancelado') return false;
  const id = String(t.id || '');
  if (id.startsWith('sandbox_staff_')) return false;
  return true;
}
