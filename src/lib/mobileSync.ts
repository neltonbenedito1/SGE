/**
 * Núcleo partilhado da API de sincronização mobile (Cloudflare Worker + servidor Express).
 *
 * Módulo PURO (sem dependências) para poder ser testado e usado em ambos os backends:
 *  - normalização de papéis
 *  - permissões por módulo/acção (espelha hasPermission() do TenantPortal)
 *  - escopo de registos para pai / estudante
 *  - sanitização de payloads de escrita
 *  - emissão de Firebase Custom Token (RS256 via WebCrypto)
 */

export type Feature = 'visualizar' | 'criar' | 'editar' | 'excluir' | 'aprovar' | 'exportar';
export type WriteAction = 'create' | 'update' | 'delete';

export interface AuthzCtx {
  /** Papel já normalizado (ver normalizeRole). */
  role: string;
  /** Documento do utilizador (users/{id}) — usado para modulo_acessos e ligação pai/estudante. */
  user?: Record<string, any> | null;
  /** Categorias globais (global_permissions). Vazio ⇒ regras legadas por papel. */
  categories?: Array<Record<string, any>>;
  userId?: string;
  email?: string;
  tenantId?: string;
}

// ---------------------------------------------------------------------------
// Papéis
// ---------------------------------------------------------------------------

export function normalizeRole(raw: unknown): string {
  const r = String(raw ?? '').toLowerCase().trim();
  if (!r) return 'estudante';
  if (r === 'super_admin' || r === 'superadmin' || r === 'super-admin') return 'super_admin';
  if (r === 'admin' || r === 'administrador' || r === 'tenant_admin') return 'admin';
  if (r === 'director' || r === 'diretor' || r === 'directores' || r.includes('direc')) return 'director';
  if (r === 'suporte' || r === 'support' || r === 'support_agent') return 'suporte';
  if (r === 'finance' || r === 'financeiro' || r === 'financas') return 'finance';
  if (r === 'docente' || r.includes('docent') || r.includes('prof')) return 'docente';
  if (r === 'pai' || r.includes('encarregado') || r === 'parent') return 'pai';
  if (r === 'estudante' || r.includes('estudant') || r.includes('alun') || r === 'student') return 'estudante';
  return r;
}

export const isSuperRole = (role: string) => role === 'super_admin';

// ---------------------------------------------------------------------------
// Colecção → módulo do portal
// ---------------------------------------------------------------------------

/** Colecções que NUNCA podem ser lidas/escritas pela API mobile. */
export const MOBILE_FORBIDDEN_COLLECTIONS = new Set(['users', 'idempotency_keys', 'user_access_tokens', 'sync_tombstones']);

/** Colecções só de leitura para o mobile. */
export const MOBILE_READONLY_COLLECTIONS = new Set(['tenants']);

/** Colecções abertas a qualquer utilizador autenticado do tenant (leitura). */
const OPEN_READ = new Set(['faq_categories', 'faq_articles', 'support_tickets', 'support_messages', 'tenants', 'configuracoes', 'feriados', 'ferias']);

/** Módulo de permissões associado a cada colecção. `null` ⇒ regra especial. */
export const COLLECTION_MODULE: Record<string, string | null> = {
  tenants: null,
  configuracoes: 'configuracao',
  provincias: 'provincias',
  escolas: 'escolas',
  salas: 'salas',
  classes_escolares: 'classes_escolares',
  cursos: 'disciplinas',
  cadeiras: 'disciplinas',
  inscricoes_cadeiras: 'estudantes',
  turmas: 'turmas',
  docentes: 'docentes',
  estudantes: 'estudantes',
  classes: 'disciplinas',
  calendario: 'calendario',
  ferias: 'calendario',
  feriados: 'calendario',
  exames_agendamentos: 'calendario',
  planoAulas: 'plano_aulas',
  atividades: 'atividades',
  pautas: 'pautas',
  pauta_geral: 'pauta_geral',
  assiduidade_logs: 'assiduidade',
  processos_aluno: 'processos',
  processos_docentes: 'processos',
  livros: 'biblioteca',
  edicoes: 'biblioteca',
  avaliacoes: 'biblioteca',
  faturas_estudantes: null, // financeiro
  pagamentos: null,         // financeiro
  notificacoes: 'notificacoes',
  support_tickets: null,
  support_messages: null,
  faq_categories: null,
  faq_articles: null,
};

const FINANCE_ROLES = new Set(['admin', 'director', 'finance', 'suporte', 'super_admin']);
const STAFF_ROLES = new Set(['admin', 'director', 'suporte', 'super_admin']);

// ---------------------------------------------------------------------------
// Permissões por módulo (espelha TenantPortal.hasPermission)
// ---------------------------------------------------------------------------

function normalizeModuleKey(k: string): string {
  if (k === 'classes') return 'classes_escolares';
  if (k === 'utilizadores' || k === 'permissoes_globais') return 'usuarios';
  if (k === 'configuracoes') return 'configuracao';
  return k;
}

export function hasModulePermission(ctx: AuthzCtx, moduleKey: string, feature: Feature = 'visualizar'): boolean {
  const key = normalizeModuleKey(moduleKey);
  if (key === 'dashboard') return true;
  const role = ctx.role;
  if (role === 'admin' || role === 'super_admin') return true;
  if (key === 'analytics' && (role === 'director' || role === 'suporte')) return true;

  // 1. Permissões específicas do utilizador
  const userCfg = ctx.user?.modulo_acessos?.[key] ?? ctx.user?.modulo_acessos?.[moduleKey];
  if (userCfg) {
    if (!userCfg.habilitado) return false;
    const a = userCfg.acoes?.[feature] ?? userCfg.funcionalidades?.[feature];
    if (a !== undefined) return !!a;
    return !!userCfg.habilitado;
  }

  // 2. Categorias globais (global_permissions)
  const cats = ctx.categories || [];
  if (cats.length > 0) {
    const cat = cats.find((c) => {
      const code = String(c.codigo || '').toLowerCase().trim();
      const id = String(c.id || '').toLowerCase().trim();
      const nome = String(c.nome || '').toLowerCase().trim();
      return code === role || id === role || nome === role || (!!role && (code.includes(role) || id.includes(role)));
    });
    if (cat?.modulos) {
      const m = cat.modulos[key] ?? cat.modulos[moduleKey];
      if (m) {
        if (!m.habilitado) return false;
        if (m.acoes) return !!m.acoes[feature];
        return !!m.habilitado;
      }
      return key === 'notificacoes';
    }
  }

  // 3. Regras legadas por papel
  if (role === 'estudante') {
    const allowed = ['atividades', 'estudantes', 'turmas', 'disciplinas', 'pauta_geral', 'pautas', 'processos', 'calendario', 'plano_aulas', 'assiduidade', 'biblioteca', 'notificacoes'];
    return allowed.includes(key) && feature === 'visualizar';
  }
  if (role === 'pai') {
    const allowed = ['atividades', 'estudantes', 'pauta_geral', 'pautas', 'processos', 'calendario', 'plano_aulas', 'assiduidade', 'notificacoes'];
    return allowed.includes(key) && feature === 'visualizar';
  }
  if (role === 'docente') {
    if (['usuarios', 'configuracao', 'provincias', 'escolas', 'auditoria'].includes(key)) return false;
    if (feature === 'visualizar') return true;
    return ['pautas', 'pauta_geral', 'processos', 'assiduidade', 'atividades', 'biblioteca', 'plano_aulas', 'notificacoes'].includes(key);
  }
  if (role === 'director' || role === 'suporte') return true;
  return feature === 'visualizar';
}

export function canReadCollection(ctx: AuthzCtx, col: string): boolean {
  if (MOBILE_FORBIDDEN_COLLECTIONS.has(col)) return false;
  if (!(col in COLLECTION_MODULE)) return false;
  if (col === 'faturas_estudantes' || col === 'pagamentos') {
    return FINANCE_ROLES.has(ctx.role) || ctx.role === 'pai' || ctx.role === 'estudante';
  }
  if (OPEN_READ.has(col)) return true;
  const mod = COLLECTION_MODULE[col];
  return !!mod && hasModulePermission(ctx, mod, 'visualizar');
}

export function canWriteCollection(ctx: AuthzCtx, col: string, action: WriteAction, existed: boolean): boolean {
  if (MOBILE_FORBIDDEN_COLLECTIONS.has(col) || MOBILE_READONLY_COLLECTIONS.has(col)) return false;
  if (!(col in COLLECTION_MODULE)) return false;

  // Suporte: qualquer utilizador autenticado abre/atualiza os seus tickets e mensagens
  if (col === 'support_tickets' || col === 'support_messages') return action !== 'delete' || STAFF_ROLES.has(ctx.role);
  if (col === 'faq_categories' || col === 'faq_articles') return STAFF_ROLES.has(ctx.role);

  // Financeiro: apenas perfis financeiros; pagamentos por gateway só via servidor
  if (col === 'faturas_estudantes') {
    if (!(FINANCE_ROLES.has(ctx.role))) return false;
    return action !== 'delete';
  }
  if (col === 'pagamentos') return false;

  // Notificações: qualquer papel pode marcar como lida (update); criar/apagar exige permissão do módulo
  if (col === 'notificacoes' && action === 'update') return true;

  const mod = COLLECTION_MODULE[col];
  if (!mod) return false;
  const feature: Feature = action === 'delete' ? 'excluir' : action === 'create' || !existed ? 'criar' : 'editar';
  return hasModulePermission(ctx, mod, feature);
}

// ---------------------------------------------------------------------------
// Escopo de registos (pai / estudante)
// ---------------------------------------------------------------------------

const STUDENT_SCOPED = new Set(['pautas', 'pauta_geral', 'assiduidade_logs', 'faturas_estudantes', 'processos_aluno', 'inscricoes_cadeiras']);

export function isScopedRole(role: string): boolean {
  return role === 'estudante' || role === 'pai';
}

/** IDs de estudantes que o utilizador pode ver (o próprio, ou os educandos). */
export function linkedStudentIds(ctx: AuthzCtx, students: Array<Record<string, any>>): Set<string> {
  const aliases = new Set<string>();
  [ctx.userId, ctx.email, ctx.user?.id, ctx.user?.email, ctx.user?.estudante_id, ctx.user?.uid]
    .filter(Boolean).forEach((v) => aliases.add(String(v).toLowerCase()));
  const out = new Set<string>();
  for (const s of students) {
    const cand = [s.id, s.user_id, s.email, s.numero_matricula].filter(Boolean).map((v: any) => String(v).toLowerCase());
    if (ctx.role === 'estudante') {
      if (cand.some((c) => aliases.has(c))) out.add(String(s.id));
    } else if (ctx.role === 'pai') {
      const parent = [s.pai_id, s.pai_email, s.encarregado_id, s.encarregado_email].filter(Boolean).map((v: any) => String(v).toLowerCase());
      if (parent.some((c) => aliases.has(c))) out.add(String(s.id));
    }
  }
  // lista explícita no utilizador
  const extra = ctx.user?.estudante_ids || ctx.user?.filhos_ids;
  if (Array.isArray(extra)) extra.forEach((id: any) => out.add(String(id)));
  return out;
}

/** Filtra os documentos de uma colecção ao âmbito do utilizador. Falha fechada para pai/estudante. */
export function scopeDocs(ctx: AuthzCtx, col: string, docs: Array<Record<string, any>>, linked: Set<string>): Array<Record<string, any>> {
  if (!isScopedRole(ctx.role)) return docs;
  if (col === 'estudantes') return docs.filter((d) => linked.has(String(d.id)));
  if (STUDENT_SCOPED.has(col)) {
    return docs.filter((d) => linked.has(String(d.estudante_id ?? d.registro_id ?? d.aluno_id ?? '')));
  }
  if (col === 'notificacoes') {
    const mine = new Set([ctx.userId, ctx.tenantId, ctx.email?.toLowerCase()].filter(Boolean).map(String));
    return docs.filter((d) => mine.has(String(d.destinatario_id ?? '')) || mine.has(String(d.destinatario_email ?? '').toLowerCase()));
  }
  if (col === 'support_tickets' || col === 'support_messages') {
    return docs.filter((d) => String(d.user_id ?? d.criado_por ?? d.autor_id ?? '') === String(ctx.userId ?? ''));
  }
  return docs;
}

/** Colecções cujo âmbito depende do utilizador (o tempo-real direto não pode ser usado para estes papéis). */
export function isScopedCollection(col: string): boolean {
  return col === 'estudantes' || col === 'notificacoes' || col === 'support_tickets' || col === 'support_messages' || STUDENT_SCOPED.has(col);
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

const PROTECTED_KEYS = new Set([
  'tenant_id', 'tenantId', 'synced_via', 'synced_by', 'senha', 'password', 'senha_temporaria', 'token_hash',
  'stripe_customer_id', 'stripe_subscription_id',
]);

/** Remove campos que o cliente nunca pode definir e valida o tamanho. */
export function sanitizePayload(payload: Record<string, any>): { ok: true; value: Record<string, any> } | { ok: false; reason: string } {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (PROTECTED_KEYS.has(k) || k.startsWith('__') || k.includes('/') || k.includes('.')) continue;
    out[k] = v;
  }
  let size = 0;
  try { size = JSON.stringify(out).length; } catch { return { ok: false, reason: 'Payload inválido' }; }
  if (size > 200_000) return { ok: false, reason: 'Payload demasiado grande' };
  return { ok: true, value: out };
}

export function tenantFieldFor(col: string): string {
  return col === 'planoAulas' ? 'tenantId' : 'tenant_id';
}
export function updatedFieldFor(col: string): string {
  return col === 'planoAulas' ? 'updatedAt' : 'updated_at';
}

// ---------------------------------------------------------------------------
// Cursor de paginação
// ---------------------------------------------------------------------------

export interface PageCursor { u?: string; n: string }

export function encodeCursor(c: PageCursor): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify(c)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(raw: string | undefined | null): PageCursor | null {
  if (!raw) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))));
    const o = JSON.parse(json);
    if (o && typeof o.n === 'string' && o.n) return { n: o.n, u: typeof o.u === 'string' ? o.u : undefined };
  } catch { /* cursor inválido */ }
  return null;
}

// ---------------------------------------------------------------------------
// Firebase Custom Token (RS256) — sem firebase-admin, funciona no Worker
// ---------------------------------------------------------------------------

function b64url(input: ArrayBuffer | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----BEGIN [A-Z ]+-----/g, '').replace(/-----END [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

export interface ServiceAccountLike { client_email: string; private_key: string }

export function parseServiceAccount(raw: string | undefined | null): ServiceAccountLike | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (o?.client_email && o?.private_key) return { client_email: String(o.client_email), private_key: String(o.private_key).replace(/\\n/g, '\n') };
  } catch { /* JSON inválido */ }
  return null;
}

export async function mintFirebaseCustomToken(
  sa: ServiceAccountLike,
  uid: string,
  claims: Record<string, any>,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: nowSec,
    exp: nowSec + 3600,
    uid,
    claims,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    'pkcs8', pemToArrayBuffer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(sig)}`;
}


/** Módulos expostos ao app (ids iguais aos do menu da web). */
export const MOBILE_MODULE_IDS = [
  'provincias', 'escolas', 'salas', 'docentes', 'estudantes', 'turmas', 'disciplinas', 'classes_escolares', 'cursos', 'cadeiras',
  'calendario', 'feriados', 'exames_agendamentos', 'plano_aulas', 'atividades', 'pauta_geral', 'assiduidade', 'processos',
  'biblioteca', 'faturas', 'notificacoes', 'support_portal',
];

/** Permissões efectivas por módulo (papel + modulo_acessos do utilizador + global_permissions). */
export function computeModulePermissions(ctx: AuthzCtx): Record<string, { visualizar: boolean; criar: boolean; editar: boolean; excluir: boolean }> {
  const out: Record<string, { visualizar: boolean; criar: boolean; editar: boolean; excluir: boolean }> = {};
  for (const id of MOBILE_MODULE_IDS) {
    out[id] = {
      visualizar: hasModulePermission(ctx, id, 'visualizar'),
      criar: hasModulePermission(ctx, id, 'criar'),
      editar: hasModulePermission(ctx, id, 'editar'),
      excluir: hasModulePermission(ctx, id, 'excluir'),
    };
  }
  return out;
}
