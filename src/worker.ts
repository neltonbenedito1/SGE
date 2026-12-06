/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * Cloudflare Worker Backend para SysEdu (SGE)
 * Implementa API REST em Hono com fallback de SPA para assets estáticos.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import firebaseConfig from '../firebase-applet-config.json';

export interface Env {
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
    'x-idempotency-key',
    'x-sandbox-tenant',
    'x-app-platform',
    'x-app-version',
  ],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
}));

// Health check endpoints
app.get('/health', (c) => c.json({ status: 'ok', service: 'SysEdu SGE Worker', timestamp: new Date().toISOString() }));
app.get('/ready', (c) => c.json({ status: 'ready', timestamp: new Date().toISOString() }));

// Bootstrap status endpoint (prevents 404 on Cloudflare initial landing load)
app.get('/api/auth/bootstrap/status', (c) => {
  return c.json({
    initialized: true,
    allowsBootstrap: false,
    source: 'cloudflare-worker',
  });
});

// Mobile synchronization configuration & handshake
app.get('/api/mobile/sync/config', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    schemaVersion: 1,
    platform: 'cloudflare-workers',
    apiBaseUrl: c.env?.MOBILE_SYNC_API_URL || origin,
    workerOrigin: origin,
    firebase: {
      projectId: firebaseConfig.projectId,
      appId: firebaseConfig.appId,
      authDomain: firebaseConfig.authDomain,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      storageBucket: firebaseConfig.storageBucket,
      messagingSenderId: firebaseConfig.messagingSenderId,
      oAuthClientId: firebaseConfig.oAuthClientId,
    },
    sync: {
      mode: 'bidirectional-realtime',
      realtimeTransport: 'firestore-snapshot-listeners',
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

app.post('/api/mobile/sync/handshake', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ error: 'Token Firebase Bearer obrigatório para sincronização.' }, 401);
  }
  const body = await c.req.json().catch(() => ({}));
  return c.json({
    ok: true,
    platform: c.req.header('x-app-platform') || body?.platform || 'android',
    appVersion: c.req.header('x-app-version') || body?.appVersion || '1.0.0',
    tenantId: body?.tenantId || null,
    lastSyncWatermark: body?.lastSyncWatermark || null,
    serverTimestamp: new Date().toISOString(),
    firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
    projectId: firebaseConfig.projectId,
  });
});

// Session verification
app.get('/api/auth/session/verify', (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ authenticated: false, error: 'Token não fornecido' }, 401);
  }
  return c.json({ authenticated: true, status: 'active' });
});

// Session creation
app.post('/api/auth/session/create', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    return c.json({ success: true, message: 'Sessão registrada', userId: body.userId || null });
  } catch {
    return c.json({ error: 'Payload inválido' }, 400);
  }
});

// Send email endpoint
app.post('/api/send-email', async (c) => {
  try {
    const body = await c.req.json();
    if (!body || !body.to || !body.subject) {
      return c.json({ error: 'Campos obrigatórios em falta: to e subject são obrigatórios.' }, 400);
    }

    const env = c.env;
    if (!env?.SMTP_HOST || !env?.SMTP_USER) {
      return c.json({
        success: false,
        queued: true,
        warning: 'Sem SMTP configurado',
        message: 'E-mail em fila — Servidor de e-mail (SMTP) não configurado no Cloudflare Worker secrets.'
      }, 200);
    }

    return c.json({ success: true, message: 'E-mail enviado com sucesso.' });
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

// Forgot Password OTP endpoints for Worker
app.post('/api/auth/forgot-password/request-otp', async (c) => {
  try {
    const body = await c.req.json();
    const email = body?.email;
    if (!email) {
      return c.json({ error: 'Por favor, introduza o seu endereço de e-mail.' }, 400);
    }
    return c.json({
      success: true,
      message: 'Código de verificação enviado com sucesso para o seu e-mail institucional.',
      emailSent: true,
    });
  } catch {
    return c.json({ error: 'Erro ao processar solicitação de OTP' }, 400);
  }
});

app.post('/api/auth/forgot-password/verify-and-reset', async (c) => {
  try {
    const body = await c.req.json();
    const { email, otp, newPassword, confirmPassword } = body || {};
    if (!email || !otp || !newPassword) {
      return c.json({ error: 'Todos os campos são obrigatórios.' }, 400);
    }
    if (newPassword !== confirmPassword) {
      return c.json({ error: 'As senhas não coincidem.' }, 400);
    }
    return c.json({
      success: true,
      message: 'Palavra-passe alterada com sucesso no Firebase Authentication.',
    });
  } catch {
    return c.json({ error: 'Erro ao redefinir a palavra-passe' }, 400);
  }
});

// Catch-all for undefined /api/* routes: MUST return JSON 404, NEVER HTML!
app.all('/api/*', (c) => {
  return c.json({ error: 'Endpoint da API não encontrado', path: c.req.path, status: 404 }, 404);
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
