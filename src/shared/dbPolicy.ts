/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Políticas de acesso por coleção (porte de firestore.rules para o servidor).
 * O browser deixa de falar com a base de dados: toda a leitura/escrita passa pela API do Worker,
 * que aplica estas regras com o "principal" autenticado (sessão própria, fase 3).
 *
 * Diferenças deliberadas face ao Firestore (endurecimento):
 *  - documentos de coleções multi-tenant SEM tenant_id/tenantId só são visíveis ao super admin;
 *  - `users`, `superusers` já não têm leitura pública;
 *  - sem e-mail "hardcoded" como super admin (o super admin vem da sessão).
 */

import type { Doc } from './dbEngine';

export interface Principal {
  uid: string;
  email?: string | null;
  role?: string | null;
  tenantId?: string | null;
  isSuperAdmin?: boolean;
}

export type Action = 'read' | 'create' | 'update' | 'delete';

type Rule =
  | 'public'
  | 'auth'
  | 'tenant'
  | 'tenant_staff'
  | 'super'
  | 'none'
  | 'self_id';

interface Policy {
  read: Rule;
  create: Rule;
  update: Rule;
  delete: Rule;
  /** O tenant do documento é o próprio id (ex.: tenant_analytics/{tenantId}). */
  tenantFromId?: boolean;
}

const ADMIN_ROLES = ['admin', 'tenant_admin', 'director', 'administrador', 'directores'];
const STUDENT_OR_PARENT = ['estudante', 'pai'];

const std = (): Policy => ({ read: 'tenant', create: 'tenant_staff', update: 'tenant_staff', delete: 'tenant_staff' });
const open = (): Policy => ({ read: 'tenant', create: 'tenant', update: 'tenant', delete: 'tenant' });
const superOnly = (): Policy => ({ read: 'super', create: 'super', update: 'super', delete: 'super' });
const locked = (): Policy => ({ read: 'none', create: 'none', update: 'none', delete: 'none' });
const authReadSuperWrite = (): Policy => ({ read: 'auth', create: 'super', update: 'super', delete: 'super' });
const appendOnlyTenant = (): Policy => ({ read: 'tenant', create: 'tenant', update: 'none', delete: 'none' });

const STANDARD_STAFF_COLLECTIONS = [
  'estudantes', 'docentes', 'turmas', 'disciplinas', 'classes_escolares', 'classes', 'salas', 'escolas',
  'provincias', 'cursos', 'cadeiras', 'inscricoes_cadeiras', 'pautas', 'pauta_geral', 'processos_aluno',
  'processos_docentes', 'calendario', 'plano_aulas', 'planoAulas', 'assiduidade_logs', 'livros', 'edicoes',
  'faturas_estudantes', 'exames_agendamentos', 'ferias', 'feriados', 'importacoes_pendentes',
  'avaliacoes_desempenho', 'relatorios_mensais', 'custom_forms', 'payment_methods',
];

const SUPPORT_TENANT_COLLECTIONS = [
  'support_tickets', 'support_messages', 'support_assignments', 'support_ratings', 'support_events',
  'support_attachments', 'conversas', 'conversa_mensagens',
];

const POLICIES: Record<string, Policy> = {
  // Coleções educativas padrão
  ...Object.fromEntries(STANDARD_STAFF_COLLECTIONS.map((c) => [c, std()])),

  atividades: { read: 'tenant', create: 'tenant', update: 'tenant', delete: 'tenant_staff' },
  notificacoes: open(),
  configuracoes: { read: 'tenant', create: 'tenant_staff', update: 'tenant_staff', delete: 'super' },
  smtp_configs: { read: 'tenant_staff', create: 'tenant_staff', update: 'tenant_staff', delete: 'tenant_staff' },
  pending_emails: { read: 'tenant_staff', create: 'tenant_staff', update: 'tenant_staff', delete: 'super' },
  avaliacoes: { read: 'tenant', create: 'tenant', update: 'tenant', delete: 'tenant_staff' },
  pagamentos: { read: 'tenant', create: 'tenant_staff', update: 'tenant_staff', delete: 'super' },
  received_emails: { read: 'tenant', create: 'tenant', update: 'tenant', delete: 'tenant_staff' },
  tenant_analytics: { read: 'tenant', create: 'tenant_staff', update: 'tenant_staff', delete: 'super', tenantFromId: true },
  idempotency_keys: { read: 'auth', create: 'auth', update: 'auth', delete: 'super' },
  global_permissions: { read: 'tenant', create: 'tenant_staff', update: 'tenant_staff', delete: 'super' },
  async_jobs: { read: 'tenant', create: 'tenant', update: 'tenant', delete: 'super' },
  planos: { read: 'public', create: 'super', update: 'super', delete: 'super' },

  // Super admin, logs e configuração
  logs_erros: { read: 'super', create: 'public', update: 'super', delete: 'super' },
  superusers: superOnly(),
  super_admin_gateways: superOnly(),
  super_admin_bank_accounts: superOnly(),
  log_admins: { read: 'super', create: 'auth', update: 'none', delete: 'none' },
  log_auditoria: appendOnlyTenant(),
  audit_logs: appendOnlyTenant(),
  system_config: { read: 'auth', create: 'super', update: 'super', delete: 'super' },
  ownership_transfers: superOnly(),
  translations_cache: { read: 'public', create: 'auth', update: 'auth', delete: 'super' },

  // FAQ e suporte
  faq_categories: authReadSuperWrite(),
  faq_articles: authReadSuperWrite(),
  faq_attachments: authReadSuperWrite(),
  faq_sugestoes: { read: 'auth', create: 'auth', update: 'auth', delete: 'super' },
  support_departments: authReadSuperWrite(),
  support_agents: authReadSuperWrite(),
  support_permissions: authReadSuperWrite(),
  ai_agent_configs: authReadSuperWrite(),
  support_distribution_rules: authReadSuperWrite(),
  ...Object.fromEntries(SUPPORT_TENANT_COLLECTIONS.map((c) => [c, { read: 'tenant', create: 'tenant', update: 'tenant', delete: 'super' } as Policy])),
  assistentes: { read: 'self_id', create: 'super', update: 'super', delete: 'super' },
  assistente_audit_logs: { read: 'super', create: 'auth', update: 'none', delete: 'none' },
  support_ai_webhooks: superOnly(),
  support_ai_plugins: superOnly(),
  support_ai_workflow_versions: superOnly(),

  // Apenas servidor (nunca acessíveis pela API genérica)
  stripe_events: locked(),
  email_queue: locked(),
  ai_agent_secrets: locked(),
  support_ai_webhook_secrets: locked(),
  user_access_tokens: locked(),
  async_jobs_dlq: locked(),
  server_sessions: locked(),
  tenant_quotas: locked(),
  password_reset_otps: locked(),
  auth_lockouts: locked(),
  rate_limit_buckets: locked(),
  user_revocations: locked(),
  auth_credentials: locked(),
};

/** Políticas por documento (têm prioridade sobre a da coleção). */
const DOC_POLICIES: Record<string, Policy> = {
  'system_config/bootstrap': { read: 'public', create: 'super', update: 'super', delete: 'super' },
  'system_config/ownership': { read: 'public', create: 'super', update: 'super', delete: 'super' },
  'system_config/platform_settings': { read: 'public', create: 'super', update: 'super', delete: 'super' },
};

export const SERVER_ONLY_COLLECTIONS: ReadonlySet<string> = new Set(
  Object.entries(POLICIES).filter(([, p]) => p.read === 'none' && p.create === 'none').map(([k]) => k),
);

function isStudentOrParent(p: Principal | null): boolean {
  return !!p && STUDENT_OR_PARENT.includes(String(p.role ?? ''));
}

function isSuper(p: Principal | null): boolean {
  return !!p?.isSuperAdmin;
}

/** Tenant efetivo de um documento. */
export function docTenantOf(collection: string, id: string, data: Record<string, any> | null | undefined): string | null {
  if (collection === 'tenants') return id;
  const t = data?.tenant_id ?? data?.tenantId;
  return typeof t === 'string' && t ? t : null;
}

function isTenantAdmin(p: Principal | null, tenantId: string | null): boolean {
  if (!p || !tenantId || p.tenantId !== tenantId) return false;
  return p.role == null || ADMIN_ROLES.includes(String(p.role));
}

export function splitPath(collection: string): string[] {
  return collection.split('/');
}

function sameStripe(a: Record<string, any> | null, b: Record<string, any> | null): boolean {
  return (
    (a?.stripe_customer_id ?? null) === (b?.stripe_customer_id ?? null) &&
    (a?.stripe_subscription_id ?? null) === (b?.stripe_subscription_id ?? null)
  );
}

function isSuperRole(d: Record<string, any> | null): boolean {
  return d?.role === 'super_admin' || d?.tipo === 'super_admin';
}

const SANDBOX_RE = /^sandbox_staff_[a-zA-Z0-9_-]+$/;

export interface AccessCtx {
  principal: Principal | null;
  collection: string;
  id: string;
  action: Action;
  existing: Doc | null;
  next: Record<string, any> | null;
}

function checkUsers(ctx: AccessCtx): boolean {
  const { principal: p, id, action, existing, next } = ctx;
  if (isSuper(p)) return true;
  if (!p) return false;
  const tenantOf = (d: Record<string, any> | null) => docTenantOf('users', id, d);
  const isSelf = p.uid === id || (!!p.email && !!existing?.email && String(existing.email).toLowerCase() === p.email.toLowerCase());
  const staff = !isStudentOrParent(p);

  if (action === 'read') return isSelf || (!!p.tenantId && tenantOf(existing) === p.tenantId);

  if (action === 'create') {
    return (
      staff &&
      !!p.tenantId &&
      tenantOf(next) === p.tenantId &&
      !isSuperRole(next) &&
      sameStripe(null, next) &&
      !next?.stripe_customer_id &&
      !next?.stripe_subscription_id
    );
  }

  if (action === 'update') {
    if (!existing || !next) return false;
    const protectedSame =
      (existing.role ?? null) === (next.role ?? null) &&
      (existing.tipo ?? null) === (next.tipo ?? null) &&
      (existing.tenant_id ?? null) === (next.tenant_id ?? null) &&
      (existing.tenantId ?? null) === (next.tenantId ?? null) &&
      (existing.ativo ?? true) === (next.ativo ?? true) &&
      sameStripe(existing, next);
    if (isSelf && protectedSame) return true;
    return (
      staff &&
      !!p.tenantId &&
      tenantOf(existing) === p.tenantId &&
      tenantOf(next) === p.tenantId &&
      !isSuperRole(existing) &&
      !isSuperRole(next) &&
      sameStripe(existing, next)
    );
  }

  // delete
  return staff && !!p.tenantId && tenantOf(existing) === p.tenantId && !isSuperRole(existing);
}

function checkTenants(ctx: AccessCtx): boolean {
  const { principal: p, id, action, existing, next } = ctx;
  if (action === 'read') return true; // mantido: leitura pública (branding pré-login)
  if (isSuper(p)) return true;
  if (!p) return false;
  const sandboxOk = SANDBOX_RE.test(id);
  if (action === 'create') return sandboxOk && next?.is_sandbox === true;
  if (action === 'delete') return sandboxOk && existing?.is_sandbox === true;
  // update
  if (sandboxOk && next?.is_sandbox === true) return true;
  return (
    isTenantAdmin(p, id) &&
    (existing?.status ?? '') === (next?.status ?? '') &&
    (existing?.plano_id ?? '') === (next?.plano_id ?? '') &&
    sameStripe(existing, next)
  );
}

function checkSubcollection(ctx: AccessCtx): boolean {
  const parts = splitPath(ctx.collection);
  const root = parts[0];
  const parentId = parts[1];
  const p = ctx.principal;
  if (isSuper(p)) return true;
  if (!p) return false;
  if (root === 'tenants') return !!p.tenantId && p.tenantId === parentId;
  if (root === 'users' && parts[2] === 'passwordHistory') {
    return ctx.action === 'read' && p.uid === parentId;
  }
  return false;
}

function evalRule(rule: Rule, policy: Policy, ctx: AccessCtx, docData: Record<string, any> | null): boolean {
  const { principal: p, collection, id } = ctx;
  switch (rule) {
    case 'public':
      return true;
    case 'auth':
      return !!p;
    case 'super':
      return isSuper(p);
    case 'none':
      return false;
    case 'self_id':
      return isSuper(p) || (!!p && p.uid === id);
    case 'tenant':
    case 'tenant_staff': {
      if (isSuper(p)) return true;
      if (!p || !p.tenantId) return false;
      if (rule === 'tenant_staff' && isStudentOrParent(p)) return false;
      const t = policy.tenantFromId ? id : docTenantOf(collection, id, docData);
      return t !== null && t === p.tenantId;
    }
  }
}

/** Equivalente a `allow <action>: if ...` do Firestore, avaliado com resource (existing) e request.resource (next). */
export function authorize(ctx: AccessCtx): boolean {
  const { collection, id, action } = ctx;

  if (collection.includes('/')) return checkSubcollection(ctx);
  if (collection === 'users') return checkUsers(ctx);
  if (collection === 'tenants') return checkTenants(ctx);
  if (SERVER_ONLY_COLLECTIONS.has(collection)) return false;

  const policy = DOC_POLICIES[`${collection}/${id}`] ?? POLICIES[collection];
  if (!policy) return false;

  const rule = policy[action];
  // Em create/update o tenant avaliado é o do documento resultante; em read/delete o existente.
  const subject = action === 'create' || action === 'update' ? ctx.next : ctx.existing;
  if (!evalRule(rule, policy, ctx, subject)) return false;

  // Um documento nunca pode mudar de tenant por atualização.
  if (action === 'update' && !isSuper(ctx.principal) && (rule === 'tenant' || rule === 'tenant_staff') && !policy.tenantFromId) {
    return docTenantOf(collection, id, ctx.existing) === docTenantOf(collection, id, ctx.next);
  }
  return true;
}

export interface QueryPlan {
  allowed: boolean;
  /** Se definido, o servidor impõe `tenant_id = forceTenantId`. */
  forceTenantId?: string | null;
  reason?: string;
}

/** Decide se uma consulta (lista/contagem) é permitida e que restrição de tenant impor. */
export function planQuery(principal: Principal | null, collection: string): QueryPlan {
  if (isSuper(principal)) return { allowed: true };
  const deny = (reason: string): QueryPlan => ({ allowed: false, reason });

  if (collection.includes('/')) {
    const parts = splitPath(collection);
    if (parts[0] === 'tenants' && principal?.tenantId && principal.tenantId === parts[1]) return { allowed: true };
    return deny('forbidden');
  }
  if (SERVER_ONLY_COLLECTIONS.has(collection)) return deny('forbidden');
  if (collection === 'tenants') return { allowed: true };
  if (collection === 'users') {
    return principal?.tenantId ? { allowed: true, forceTenantId: principal.tenantId } : deny('forbidden');
  }

  const policy = POLICIES[collection];
  if (!policy) return deny('forbidden');
  if (policy.tenantFromId && policy.read !== 'public') return deny('forbidden');

  switch (policy.read) {
    case 'public':
      return { allowed: true };
    case 'auth':
      return principal ? { allowed: true } : deny('unauthenticated');
    case 'tenant':
    case 'tenant_staff':
      if (!principal?.tenantId) return deny('forbidden');
      if (policy.read === 'tenant_staff' && isStudentOrParent(principal)) return deny('forbidden');
      return { allowed: true, forceTenantId: principal.tenantId };
    default:
      return deny('forbidden');
  }
}
