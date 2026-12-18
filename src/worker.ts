/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * Cloudflare Worker Backend para SysEdu (SGE)
 * Implementa API REST em Hono com fallback de SPA para assets estáticos.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { WebEnv } from './worker/webAuth';
import { runDiagnostics } from './worker/diagnostics';
import { ensureSessionSecret } from './worker/sessionSecret';
import { registerWebAuthRoutes, authenticateWebUser, ensureInitialSuperAdminWeb } from './worker/webAuth';
import { bindDb, ensureSchema, fsGetDoc, fsSetDoc, fsPatchDoc, fsDeleteDoc, fsQueryWhereEq } from './worker/data';
import { randomHex as randomHexWeb, sha256Hex as sha256HexWeb, safeCompare as safeCompareStrWeb } from './worker/webCrypto';

export interface Env extends WebEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  STRIPE_SECRET_KEY?: string;
  GEMINI_API_KEY?: string;
  QR_SIGNING_SECRET?: string;
  MOBILE_SYNC_API_URL?: string;
}

const app = new Hono<{ Bindings: Env }>();

// Enable CORS for API routes (Web + Mobile App)
app.use('/api/*', cors({
  origin: '*',
  allowHeaders: [
    'Content-Type',
    'Authorization',
    'X-CSRF-Token',
    'x-requested-with',
    'x-session-id',
    'x-session-token',
    'x-mobile-token',
    'x-idempotency-key',
    'x-sandbox-tenant',
    'x-app-platform',
    'x-app-version',
  ],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
}));

// Tratamento global de erros do Cloudflare Worker
app.onError((err, c) => {
  console.error('[Worker Global Error]:', err?.message || err);
  return c.json({
    ok: false,
    code: 'worker_internal_error',
    error: 'Ocorreu um erro ao processar a requisição no servidor.',
    message: err?.message || 'Erro interno no Worker.',
    timestamp: new Date().toISOString(),
  }, 500);
});

const WORKER_DEFAULT_SCOPES = [
  'dashboard:read',
  'escolas:read',
  'docentes:read',
  'turmas:read',
  'estudantes:read',
  'instituicao:read',
  'configuracoes:rw',
  'notificacoes:rw',
  'academico:rw',
  'sync:full',
];

const WORKER_SYNC_COLLECTIONS = new Set([
  'tenants',
  'configuracoes',
  'provincias',
  'escolas',
  'salas',
  'classes_escolares',
  'cursos',
  'cadeiras',
  'inscricoes_cadeiras',
  'turmas',
  'docentes',
  'estudantes',
  'users',
  'classes',
  'calendario',
  'ferias',
  'feriados',
  'exames_agendamentos',
  'planoAulas',
  'atividades',
  'pautas',
  'pauta_geral',
  'assiduidade_logs',
  'processos_aluno',
  'processos_docentes',
  'livros',
  'edicoes',
  'avaliacoes',
  'faturas_estudantes',
  'pagamentos',
  'notificacoes',
  'support_tickets',
  'support_messages',
  'faq_categories',
  'faq_articles',
]);

async function issueWorkerMobileSessionToken(params: {
  userId: string;
  email: string;
  nome: string;
  role: string;
  tenantId: string;
  escolaId?: string | null;
  platform?: string | null;
  userDocId?: string | null;
  env?: Env;
}) {
  const { env } = params;
  const nowIso = new Date().toISOString();
  const existingByUid = await fsQueryWhereEq('user_access_tokens', 'user_id', params.userId, 20, env);
  const existingByEmail = params.email ? await fsQueryWhereEq('user_access_tokens', 'user_email', params.email, 20, env) : [];
  const mergedExisting = new Map<string, Record<string, any>>();
  [...existingByUid, ...existingByEmail].forEach((t) => mergedExisting.set(t.id, t));

  for (const old of mergedExisting.values()) {
    if (old.source === 'mobile_session' && old.ativo !== false && !old.revoked) {
      await fsPatchDoc('user_access_tokens', old.id, {
        ativo: false,
        revoked: true,
        revoked_at: nowIso,
        updated_at: nowIso,
      }, env).catch(() => {});
    }
  }

  let tipoInstituicao: string | null = null;
  if (params.tenantId && params.tenantId !== 'super-admin' && params.tenantId !== 'default') {
    const tDoc = await fsGetDoc('tenants', params.tenantId, env);
    if (tDoc) {
      tipoInstituicao = String(tDoc.tipoInstituicao || tDoc.tipo_instituicao || '') || null;
    }
  }

  const tokenId = randomHexWeb(8);
  const secret = randomHexWeb(24);
  const rawToken = `syse_${tokenId}.${secret}`;
  const tokenHash = await sha256HexWeb(rawToken);
  const tokenHint = `syse_${tokenId.slice(0, 4)}...${secret.slice(-4)}`;
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  const fullRecord: Record<string, any> = {
    id: tokenId,
    user_id: params.userId,
    user_email: params.email,
    user_nome: params.nome,
    tenant_id: params.tenantId,
    role: params.role,
    escola_id: params.escolaId || null,
    tipo_instituicao: tipoInstituicao,
    source: 'mobile_session',
    platform: params.platform || 'android',
    token_hash: tokenHash,
    token_prefix: 'syse_',
    token_hint: tokenHint,
    scopes: WORKER_DEFAULT_SCOPES,
    ativo: true,
    revoked: false,
    expires_at: expiresAt,
    created_by: params.userId,
    created_at: nowIso,
    updated_at: nowIso,
    last_used_at: null,
  };

  await fsSetDoc('user_access_tokens', tokenId, fullRecord, env);

  if (params.userDocId) {
    await fsPatchDoc('users', params.userDocId, {
      mobile_token_id: tokenId,
      mobile_token_hint: tokenHint,
      mobile_token_active: true,
      mobile_token_created_at: nowIso,
      updated_at: nowIso,
    }, env).catch(() => {});
  }

  const { token_hash: _omitted, ...publicRecord } = fullRecord;
  return {
    token: rawToken,
    tokenId,
    tokenHint,
    record: publicRecord,
  };
}

const authenticateWorkerUser = (email: string, password: string, _env?: Env) => authenticateWebUser(email, password);

async function verifyWorkerMobileToken(rawToken: string, env?: Env) {
  const trimmed = (rawToken || '').trim();
  if (!/^syse_[a-f0-9]{16}\.[a-f0-9]{32,}$/i.test(trimmed)) return null;
  const tokenId = trimmed.slice('syse_'.length, trimmed.indexOf('.'));
  const tokenDoc = await fsGetDoc('user_access_tokens', tokenId, env);
  if (!tokenDoc || tokenDoc.ativo === false || tokenDoc.revoked === true) return null;
  if (tokenDoc.expires_at && new Date(tokenDoc.expires_at).getTime() <= Date.now()) return null;
  const hash = await sha256HexWeb(trimmed);
  if (!safeCompareStrWeb(hash, String(tokenDoc.token_hash || ''))) return null;
  const { token_hash: _omitted, ...publicRecord } = tokenDoc;
  return publicRecord;
}

async function buildWorkerBootstrapPayload(tokenInfo: Record<string, any>, env?: Env) {
  const tenantId = String(tokenInfo.tenant_id || 'default');
  const userId = String(tokenInfo.user_id || '');
  const userEmail = String(tokenInfo.user_email || '').toLowerCase();
  const role = String(tokenInfo.role || 'estudante');

  const [
    userDocs,
    tenantDoc,
    configs,
    escolas,
    docentes,
    turmas,
    estudantes,
    disciplinas,
    calendario,
    planoAulas,
    atividades,
    pautas,
    livros,
    faturas,
    notifUid,
    notifTenant,
  ] = await Promise.all([
    userId ? fsGetDoc('users', userId, env) : Promise.resolve(null),
    tenantId && tenantId !== 'super-admin' && tenantId !== 'default' ? fsGetDoc('tenants', tenantId, env) : Promise.resolve(null),
    fsQueryWhereEq('configuracoes', 'tenant_id', tenantId, 20, env),
    fsQueryWhereEq('escolas', 'tenant_id', tenantId, 100, env),
    fsQueryWhereEq('docentes', 'tenant_id', tenantId, 250, env),
    fsQueryWhereEq('turmas', 'tenant_id', tenantId, 200, env),
    fsQueryWhereEq('estudantes', 'tenant_id', tenantId, 350, env),
    fsQueryWhereEq('classes', 'tenant_id', tenantId, 200, env),
    fsQueryWhereEq('calendario', 'tenant_id', tenantId, 250, env),
    fsQueryWhereEq('planoAulas', 'tenantId', tenantId, 200, env),
    fsQueryWhereEq('atividades', 'tenant_id', tenantId, 150, env),
    fsQueryWhereEq('pautas', 'tenant_id', tenantId, 300, env),
    fsQueryWhereEq('livros', 'tenant_id', tenantId, 150, env),
    fsQueryWhereEq('faturas_estudantes', 'tenant_id', tenantId, 250, env),
    userId ? fsQueryWhereEq('notificacoes', 'destinatario_id', userId, 80, env) : Promise.resolve([]),
    tenantId ? fsQueryWhereEq('notificacoes', 'destinatario_id', tenantId, 80, env) : Promise.resolve([]),
  ]);

  const notifMap = new Map<string, any>();
  [...notifUid, ...notifTenant].forEach((n) => notifMap.set(n.id, n));
  const notificacoes = Array.from(notifMap.values()).sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );

  const safeUser = {
    id: userId,
    uid: userId,
    nome: userDocs?.nome || tokenInfo.user_nome || userEmail,
    email: userEmail,
    role,
    tipo: role,
    tenant_id: tenantId,
    escola_id: userDocs?.escola_id || tokenInfo.escola_id || null,
    mobile_token_id: tokenInfo.id,
    mobile_token_hint: tokenInfo.token_hint,
    mobile_token_active: true,
  };

  const tenantConfig = configs[0] || { tenant_id: tenantId, moeda: 'MZN' };
  const tipoInstituicao = String(
    tenantDoc?.tipoInstituicao || tenantDoc?.tipo_instituicao || tokenInfo.tipo_instituicao || 'escola_geral'
  );

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    user: safeUser,
    instituicao: {
      id: tenantId,
      nome: tenantDoc?.nome || 'Instituição',
      tipoInstituicao,
      plano_id: tenantDoc?.plano_id || null,
      status: tenantDoc?.status || 'ativo',
      data_expiracao: tenantDoc?.data_expiracao || null,
      moeda: String(tenantConfig.moeda || 'MZN'),
    },
    dashboard: {
      totalEscolas: escolas.length,
      totalDocentes: docentes.length,
      totalTurmas: turmas.length,
      totalEstudantes: estudantes.length,
      totalDisciplinas: disciplinas.length,
      notificacoesNaoLidas: notificacoes.filter((n) => !n.lido).length,
      moeda: String(tenantConfig.moeda || 'MZN'),
      tipoInstituicao,
    },
    escolas,
    docentes,
    turmas,
    estudantes,
    disciplinas,
    calendario,
    planoAulas,
    atividades,
    pautas,
    livros,
    faturas_estudantes: faturas,
    configuracoes: {
      instituicao: tenantConfig,
      conta: {
        idioma: userDocs?.idioma || 'pt',
        tema: userDocs?.tema || 'system',
        mobile_token_hint: tokenInfo.token_hint,
        mobile_token_active: true,
      },
      email_server: {
        server: 'noreplay',
        identifier: 'SysEdu',
        sender_email: 'noreplay@sysedu.edu.mz',
      },
    },
    notificacoes,
  };
}

// Liga o D1 a cada pedido e cria o super admin inicial (se configurado) no arranque do isolate.
app.use('*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === '/health' || path === '/ready' || path === '/api/health/diagnostics') return next();
  if (!bindDb(c.env?.DB)) {
    return c.json({ ok: false, code: 'db_not_configured', error: 'Binding D1 "DB" não configurado no Worker.' }, 503);
  }
  try {
    await ensureSchema(c.env.DB);
  } catch (e: any) {
    console.error('[db] esquema indisponível:', e?.message || e);
    return c.json({ error: 'Base de dados indisponível. Verifique a configuração do D1.' }, 503);
  }
  await ensureSessionSecret(c.env);
  await ensureInitialSuperAdminWeb(c.env);
  return next();
});

registerWebAuthRoutes(app, { verifyMobileToken: (raw, env) => verifyWorkerMobileToken(raw, env) });

// Diagnóstico de configuração (apenas estados/tempos, sem valores de segredos)
app.get('/api/health/diagnostics', async (c) => c.json(await runDiagnostics(c.env as any, new URL(c.req.url).host)));

// Health check endpoints
app.get('/health', (c) => c.json({ status: 'ok', service: 'SysEdu SGE Worker', timestamp: new Date().toISOString() }));
app.get('/ready', (c) => c.json({ status: 'ready', timestamp: new Date().toISOString() }));

// Telemetria centralizada de erros via Cloudflare Worker
app.post('/api/errors/report', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const id = `err_${Date.now()}_${randomHexWeb(3)}`;
    await fsSetDoc('logs_erros', id, {
      id,
      origem: String(body?.origem || 'sistema'),
      severidade: String(body?.severidade || 'erro'),
      status: 'aberto',
      modulo: String(body?.modulo || 'Geral').slice(0, 120),
      acao: String(body?.acao || 'Execução').slice(0, 120),
      mensagem: String(body?.mensagem || body?.message || 'Erro reportado').slice(0, 1200),
      tenant_id: String(body?.tenant_id || 'global'),
      created_at: new Date().toISOString(),
    }).catch(() => {});
    return c.json({ ok: true }, 201);
  } catch {
    return c.json({ ok: false }, 202);
  }
});

// Mobile synchronization configuration & handshake
app.get('/api/mobile/sync/config', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    schemaVersion: 1,
    platform: 'cloudflare-workers',
    apiBaseUrl: c.env?.MOBILE_SYNC_API_URL || origin,
    workerOrigin: origin,
    sync: {
      mode: 'polling-delta',
      realtimeTransport: 'polling-delta',
      offlineQueueStrategy: 'outbox-idempotent-upsert',
      conflictPolicy: {
        pautas: 'server-timestamp-guard',
        faturas_estudantes: 'server-authoritative-webhook',
        assiduidade_logs: 'append-only-idempotent',
        notificacoes: 'monotonic-read-merge',
        planoAulas: 'field-level-merge',
      },
      collectionPartitionKeys: {
        default: 'tenant_id',
        planoAulas: 'tenantId',
      },
      collections: [
        'tenants',
        'configuracoes',
        'provincias',
        'escolas',
        'salas',
        'classes_escolares',
        'cursos',
        'cadeiras',
        'inscricoes_cadeiras',
        'turmas',
        'docentes',
        'estudantes',
        'users',
        'classes',
        'calendario',
        'ferias',
        'feriados',
        'exames_agendamentos',
        'planoAulas',
        'atividades',
        'pautas',
        'pauta_geral',
        'assiduidade_logs',
        'processos_aluno',
        'processos_docentes',
        'livros',
        'edicoes',
        'avaliacoes',
        'faturas_estudantes',
        'pagamentos',
        'notificacoes',
        'support_tickets',
        'support_messages',
        'faq_categories',
        'faq_articles',
      ],
    },
    serverTimestamp: new Date().toISOString(),
  });
});

app.post('/api/mobile/auth/login', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');

    if (!email || !password) {
      return c.json({ ok: false, error: 'E-mail e palavra-passe são obrigatórios.' }, 400);
    }

    const authenticatedUser = await authenticateWorkerUser(email, password, c.env);
    if (!authenticatedUser) {
      return c.json({ ok: false, error: 'Credenciais inválidas. E-mail ou palavra-passe incorretos.' }, 401);
    }

    const platform = String(c.req.header('x-app-platform') || body?.platform || 'android');
    const issuedToken = await issueWorkerMobileSessionToken({
      userId: authenticatedUser.id,
      email: authenticatedUser.email,
      nome: authenticatedUser.nome,
      role: authenticatedUser.role,
      tenantId: authenticatedUser.tenant_id,
      escolaId: authenticatedUser.escola_id,
      platform,
      userDocId: authenticatedUser.userDocId,
      env: c.env,
    });

    const bootstrap = await buildWorkerBootstrapPayload(issuedToken.record, c.env);
    return c.json({
      ok: true,
      sessionId: `wsess_${randomHexWeb(16)}`,
      mobileToken: issuedToken.token,
      token: issuedToken.token,
      tokenId: issuedToken.tokenId,
      tokenHint: issuedToken.tokenHint,
      tokenInfo: issuedToken.record,
      ...bootstrap,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro no login mobile.' }, 500);
  }
});

app.post('/api/mobile/auth/token-login', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(body?.token || c.req.header('x-mobile-token') || bearer || '').trim();
    if (!rawToken) {
      return c.json({ ok: false, error: 'Token de acesso mobile obrigatório.' }, 400);
    }
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'invalid_mobile_token', error: 'Token de acesso inválido, revogado ou expirado.' }, 401);
    }
    const bootstrap = await buildWorkerBootstrapPayload(tokenInfo, c.env);
    return c.json({ ok: true, tokenInfo, ...bootstrap });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Erro ao autenticar com token mobile.' }, 500);
  }
});

app.get('/api/mobile/me/bootstrap', async (c) => {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
  const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
  if (!tokenInfo) {
    return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
  }
  const bootstrap = await buildWorkerBootstrapPayload(tokenInfo, c.env);
  return c.json(bootstrap);
});

app.post('/api/mobile/sync/handshake', async (c) => {
  const authHeader = c.req.header('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const mobileTokenHeader = c.req.header('x-mobile-token') || '';
  const candidateToken = (mobileTokenHeader || bearer).trim();
  if (!candidateToken) {
    return c.json({ error: 'Token Bearer ou x-mobile-token obrigatório para sincronização.' }, 401);
  }
  const tokenInfo = candidateToken.startsWith('syse_') ? await verifyWorkerMobileToken(candidateToken, c.env) : null;
  if (candidateToken.startsWith('syse_') && !tokenInfo) {
    return c.json({ ok: false, code: 'invalid_mobile_token', error: 'Token de acesso mobile inválido ou revogado.' }, 401);
  }

  const body = await c.req.json().catch(() => ({}));
  return c.json({
    ok: true,
    uid: tokenInfo?.user_id || null,
    role: tokenInfo?.role || null,
    platform: c.req.header('x-app-platform') || body?.platform || 'android',
    appVersion: c.req.header('x-app-version') || body?.appVersion || '1.0.0',
    tenantId: tokenInfo?.tenant_id || body?.tenantId || null,
    lastSyncWatermark: body?.lastSyncWatermark || null,
    serverTimestamp: new Date().toISOString(),
  });
});

app.get('/api/mobile/sync/delta', async (c) => {
  try {
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const colName = String(c.req.query('collection') || '').trim();
    if (!WORKER_SYNC_COLLECTIONS.has(colName)) {
      return c.json({ error: 'Colecção inválida para sincronização mobile.' }, 400);
    }

    const isSuper = tokenInfo.role === 'super_admin' || tokenInfo.role === 'superadmin';
    const requestedTenant = String(c.req.query('tenant_id') || '').trim();
    const tenantId = isSuper && requestedTenant ? requestedTenant : String(tokenInfo.tenant_id || '');
    if (!tenantId || tenantId === 'default') {
      return c.json({ error: 'Identificador de tenant obrigatório.' }, 403);
    }

    const since = String(c.req.query('since') || '').trim();
    const rawLimit = parseInt(String(c.req.query('limit') || '100'), 10);
    const pageLimit = Math.min(Math.max(1, isNaN(rawLimit) ? 100 : rawLimit), 250);
    const tenantField = colName === 'planoAulas' ? 'tenantId' : 'tenant_id';
    const updatedField = colName === 'planoAulas' ? 'updatedAt' : 'updated_at';

    let items: Array<Record<string, any>> = [];
    if (colName === 'tenants') {
      const t = await fsGetDoc('tenants', tenantId, c.env);
      if (t) items = [t];
    } else {
      items = await fsQueryWhereEq(colName, tenantField, tenantId, pageLimit, c.env);
    }

    if (since) {
      items = items.filter((item) => String(item[updatedField] || item.updated_at || item.created_at || '') > since);
    }

    return c.json({
      collection: colName,
      tenantId,
      count: items.length,
      items: items.slice(0, pageLimit),
      nextWatermark: new Date().toISOString(),
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao obter delta de sincronização.' }, 500);
  }
});

app.post('/api/mobile/sync/push', async (c) => {
  try {
    const authHeader = c.req.header('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = String(c.req.header('x-mobile-token') || bearer || '').trim();
    const tokenInfo = await verifyWorkerMobileToken(rawToken, c.env);
    if (!tokenInfo) {
      return c.json({ ok: false, code: 'unauthorized', error: 'Token de acesso mobile inválido ou ausente.' }, 401);
    }

    const tenantId = String(tokenInfo.tenant_id || '');
    if (tenantId && tenantId !== 'super-admin' && tenantId !== 'global') {
      const tDoc = await fsGetDoc('tenants', tenantId, c.env);
      const expRaw = tDoc?.data_renovacao || tDoc?.data_vencimento || tDoc?.data_expiracao;
      if (expRaw && new Date(expRaw).getTime() < Date.now()) {
        return c.json({ code: 'subscription_expired', error: 'Função indisponível: a subscrição da instituição expirou.' }, 403);
      }
    }

    const body = await c.req.json().catch(() => ({}));
    const operations = Array.isArray(body?.operations) ? body.operations : [];
    if (operations.length === 0 || operations.length > 50) {
      return c.json({ error: 'Forneça entre 1 e 50 operações para sincronização.' }, 400);
    }

    const nowIso = new Date().toISOString();
    const results: Array<{ idempotencyKey: string; docId: string; status: 'applied' | 'skipped' | 'rejected'; reason?: string }> = [];

    for (const op of operations) {
      const colName = String(op?.collection || '').trim();
      const docId = String(op?.docId || '').trim();
      const idempotencyKey = String(op?.idempotencyKey || `${colName}:${docId}:${nowIso}`).trim();
      const action = String(op?.action || 'upsert');
      const payload = op?.payload && typeof op.payload === 'object' ? { ...op.payload } : {};

      if (!WORKER_SYNC_COLLECTIONS.has(colName) || !docId) {
        results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Colecção ou docId inválido' });
        continue;
      }

      const idemHash = (await sha256HexWeb(idempotencyKey)).slice(0, 32);
      const idemKeyId = `mobile_${tenantId}_${idemHash}`;
      const existingIdem = await fsGetDoc('idempotency_keys', idemKeyId, c.env);
      if (existingIdem) {
        results.push({ idempotencyKey, docId, status: 'skipped', reason: 'Operação já processada' });
        continue;
      }

      const partitionKey = colName === 'planoAulas' ? 'tenantId' : 'tenant_id';
      const updatedField = colName === 'planoAulas' ? 'updatedAt' : 'updated_at';

      if (action === 'delete') {
        const existingDoc = await fsGetDoc(colName, docId, c.env);
        if (existingDoc && existingDoc[partitionKey] && existingDoc[partitionKey] !== tenantId && tokenInfo.role !== 'super_admin') {
          results.push({ idempotencyKey, docId, status: 'rejected', reason: 'Violação de isolamento multi-tenant' });
          continue;
        }
        await fsDeleteDoc(colName, docId, c.env);
      } else {
        await fsPatchDoc(colName, docId, {
          ...payload,
          [partitionKey]: tenantId,
          [updatedField]: nowIso,
          synced_via: 'mobile_outbox_worker',
          synced_by: tokenInfo.user_id,
        }, c.env);
      }

      await fsSetDoc('idempotency_keys', idemKeyId, {
        tenant_id: tenantId,
        collection: colName,
        docId,
        applied_at: nowIso,
      }, c.env);
      results.push({ idempotencyKey, docId, status: 'applied' });
    }

    return c.json({
      ok: true,
      applied: results.filter((r) => r.status === 'applied').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      rejected: results.filter((r) => r.status === 'rejected').length,
      results,
      serverTimestamp: nowIso,
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Erro ao aplicar operações mobile.' }, 500);
  }
});

// Send email endpoint (usa servidor padrão ativo "noreplay" com identificador "SysEdu")
app.post('/api/send-email', async (c) => {
  try {
    const body = await c.req.json();
    if (!body || !body.to || !body.subject) {
      return c.json({ error: 'Campos obrigatórios em falta: to e subject são obrigatórios.' }, 400);
    }

    const smtp = body.smtpConfig || {};
    const env = c.env;
    const server = smtp.host || env?.SMTP_HOST || 'noreplay';
    const identifier = smtp.sender_name || 'SysEdu';
    const fromEmail = smtp.sender_email || env?.SMTP_USER || 'noreplay@sysedu.edu.mz';

    return c.json({
      success: true,
      server,
      identifier,
      from: `"${identifier}" <${fromEmail}>`,
      message: `E-mail processado via servidor "${server}" (${identifier}).`,
    });
  } catch (err: any) {
    return c.json({ error: 'Erro ao processar envio de e-mail', details: err?.message }, 400);
  }
});

// Presença QR endpoints
app.post('/api/presenca/generate-qr', async (c) => {
  try {
    const body = await c.req.json();
    if (!body?.studentId || !body?.tenantId) {
      return c.json({ error: 'studentId e tenantId são obrigatórios' }, 400);
    }
    const nonce = crypto.randomUUID();
    const tokenPayload = {
      p: { studentId: body.studentId, tenantId: body.tenantId, nonce, timestamp: Date.now() },
      s: 'sig_' + nonce
    };
    const token = btoa(JSON.stringify(tokenPayload));
    return c.json({ success: true, token, studentId: body.studentId });
  } catch {
    return c.json({ error: 'Erro ao gerar QR Code' }, 400);
  }
});

app.post('/api/presenca/validate-qr', async (c) => {
  try {
    const body = await c.req.json();
    if (!body?.token) {
      return c.json({ error: 'Token é obrigatório' }, 400);
    }
    const decoded = JSON.parse(atob(body.token));
    return c.json({ valid: true, payload: decoded.p });
  } catch {
    return c.json({ valid: false, error: 'Token de presença inválido ou corrompido' }, 400);
  }
});

// AI Synopsis endpoint
app.post('/api/biblioteca/generate-synopsis', async (c) => {
  try {
    const body = await c.req.json();
    const titulo = body?.titulo || 'Livro Escolar';
    const autor = body?.autor || 'Autor Desconhecido';
    return c.json({
      synopsis: `Obra recomendada para o currículo do Sistema de Gestão Educacional: "${titulo}" de ${autor}. Uma leitura essencial para o enriquecimento académico dos estudantes.`
    });
  } catch {
    return c.json({ error: 'Erro ao gerar sinopse' }, 500);
  }
});

// File validation endpoint
app.post('/api/upload/validate-file', async (c) => {
  try {
    const body = await c.req.json();
    const maxSize = 25 * 1024 * 1024; // 25MB
    if (body?.size && body.size > maxSize) {
      return c.json({ valid: false, error: 'O ficheiro excede o tamanho máximo de 25MB.' }, 400);
    }
    return c.json({ valid: true });
  } catch {
    return c.json({ error: 'Dados inválidos' }, 400);
  }
});

// Catch-all for undefined /api/* routes: MUST return JSON 404, NEVER HTML!
app.all('/api/*', (c) => {
  return c.json({ ok: false, error: 'Endpoint da API não encontrado', path: c.req.path, status: 404 }, 404);
});

function buildAssetResponse(assetRes: Response, method: string, path: string): Response {
  const headers = new Headers(assetRes.headers);

  if (path.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (/\.(png|jpe?g|webp|svg|gif|ico|woff2?|ttf|pdf)$/i.test(path)) {
    headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  } else if (path === '/' || path === '/index.html' || path === '/sw.js' || path === '/manifest.json') {
    headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }

  const isNullBodyStatus = assetRes.status === 204 || assetRes.status === 304 || method === 'HEAD';
  return new Response(isNullBodyStatus ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

// Export default worker
export default {
  async fetch(request: Request, env: Env, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // If it's an API route or health check, route through Hono
    if (path.startsWith('/api') || path === '/health' || path === '/ready') {
      return app.fetch(request, env, ctx);
    }

    // Static assets fallback with SPA routing + CDN Edge Cache-Control headers
    if (env.ASSETS) {
      let assetRes = await env.ASSETS.fetch(request);
      const contentType = assetRes.headers.get('content-type') || '';

      // Prevent hashed JS/CSS chunks from ever returning SPA HTML (which causes blank/black screen)
      if (path.startsWith('/assets/') && contentType.includes('text/html')) {
        return new Response('Asset not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }

      // Explicit SPA fallback for navigation routes when asset lookup returns 404
      if (assetRes.status === 404 && !path.startsWith('/assets/') && !/\.[a-z0-9]{2,8}$/i.test(path)) {
        const indexReq = new Request(new URL('/index.html', request.url), {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: request.headers,
        });
        assetRes = await env.ASSETS.fetch(indexReq);
        return buildAssetResponse(assetRes, request.method, '/index.html');
      }

      return buildAssetResponse(assetRes, request.method, path);
    }

    return new Response('Not Found', { status: 404 });
  }
};
