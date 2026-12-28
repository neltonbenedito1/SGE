/**
 * Entrada do Worker.
 *
 * As rotas da Central de Atendimento e dos Agentes (`server/routes/support*.ts`) foram escritas para
 * Express e só existiam no servidor Node, por isso em produção o painel do Super Admin recebia 404.
 * Este ficheiro monta as mesmas rotas dentro do Worker; tudo o resto segue para `src/worker.ts`.
 */
import base from './worker';
import { sessionSecret } from './worker/webSession';
import { ensureSessionSecret } from './worker/sessionSecret';

type Handler = (req: any, res: any, next: (err?: unknown) => void) => unknown;
interface Route { method: string; pattern: RegExp; keys: string[]; handlers: Handler[] }

const AGENT_PATHS = /^\/api\/(superadmin\/assistant\/|webhooks\/)/;

let routesPromise: Promise<Route[]> | null = null;

async function loadRoutes(env: any): Promise<Route[]> {
  // Os módulos do servidor leem `process.env` ao serem importados: preencher antes do import.
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') process.env[k] = v;
  process.env.SESSION_SIGNING_SECRET = sessionSecret(env);

  // No Worker `setInterval` devolve um número, sem `.unref()` (usado pelo limitador de pedidos).
  const nativeSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((...args: Parameters<typeof nativeSetInterval>) => {
    const id = nativeSetInterval(...args);
    return { id, unref() {}, ref() {} };
  }) as any;
  const modules = await Promise.all([
    import('../server/routes/supportTeamRoutes'),
    import('../server/routes/supportTicketRoutes'),
    import('../server/routes/supportAiRoutes'),
    import('../server/routes/supportDistributionRoutes'),
    import('../server/routes/supportAnalyticsRoutes'),
  ]).finally(() => { globalThis.setInterval = nativeSetInterval; });
  const routes: Route[] = [];
  const add = (method: string) => (path: string, ...handlers: Handler[]) => {
    const keys: string[] = [];
    const source = path.replace(/:(\w+)/g, (_m, key) => (keys.push(key), '([^/]+)'));
    routes.push({ method, pattern: new RegExp(`^${source}/?$`), keys, handlers });
  };
  const app = {
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'),
  } as any;
  const [team, tickets, ai, distribution, analytics] = modules;
  team.registerSupportTeamRoutes(app);
  tickets.registerSupportTicketRoutes(app);
  ai.registerSupportAiRoutes(app);
  distribution.registerSupportDistributionRoutes(app);
  analytics.registerSupportAnalyticsRoutes(app);
  return routes;
}

function parseCookies(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const value = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(value); } catch { out[part.slice(0, i).trim()] = value; }
  }
  return out;
}

async function runRoute(request: Request, url: URL, route: Route, match: RegExpMatchArray): Promise<Response> {
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });

  const raw = ['GET', 'HEAD'].includes(request.method) ? '' : await request.text();
  let body: any = {};
  if (raw) {
    try { body = JSON.parse(raw); } catch {
      return Response.json({ error: 'JSON inválido.' }, { status: 400 });
    }
  }

  const ip = headers['cf-connecting-ip'] || '';
  const req: any = {
    method: request.method,
    path: url.pathname,
    url: url.pathname + url.search,
    originalUrl: url.pathname + url.search,
    protocol: url.protocol.replace(':', ''),
    secure: url.protocol === 'https:',
    hostname: url.hostname,
    query: Object.fromEntries(url.searchParams),
    params: Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])])),
    headers,
    cookies: parseCookies(headers.cookie || ''),
    body,
    rawBody: raw,
    ip,
    socket: { remoteAddress: ip },
    requestId: headers['cf-ray'] || crypto.randomUUID(),
    get: (name: string) => headers[name.toLowerCase()],
    header: (name: string) => headers[name.toLowerCase()],
  };

  return new Promise<Response>((resolve, reject) => {
    const out = new Headers();
    let status = 200;
    const finish = (payload: BodyInit | null) => {
      if (res.headersSent) return res;
      res.headersSent = true;
      resolve(new Response(status === 204 ? null : payload, { status, headers: out }));
      return res;
    };
    const res: any = {
      headersSent: false,
      get statusCode() { return status; },
      set statusCode(code: number) { status = code; },
      status(code: number) { status = code; return res; },
      setHeader(name: string, value: unknown) { out.set(name, String(value)); return res; },
      set(name: string, value: unknown) { return res.setHeader(name, value); },
      getHeader: (name: string) => out.get(name) ?? undefined,
      on: () => res,
      json(data: unknown) { out.set('Content-Type', 'application/json; charset=utf-8'); return finish(JSON.stringify(data)); },
      send(data: any) { return data && typeof data === 'object' ? res.json(data) : finish(data ?? null); },
      end(data?: string) { return finish(data ?? null); },
    };

    let index = 0;
    const next = (err?: unknown) => {
      if (err) return reject(err);
      const handler = route.handlers[index++];
      if (!handler) return void finish(null);
      try {
        Promise.resolve(handler(req, res, next)).catch(reject);
      } catch (e) {
        reject(e);
      }
    };
    next();
  });
}

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    if (!AGENT_PATHS.test(url.pathname) || request.method === 'OPTIONS' || !env.DB) {
      return base.fetch(request, env, ctx);
    }
    try {
      // Este pedido faz o Worker base preparar a base de dados antes de a usarmos.
      await base.fetch(new Request(new URL('/api/auth/session/verify', url)), env, ctx);
      await ensureSessionSecret(env);
      routesPromise ??= loadRoutes(env).catch((e) => { routesPromise = null; throw e; });
      for (const route of await routesPromise) {
        const match = route.method === request.method && url.pathname.match(route.pattern);
        if (match) return await runRoute(request, url, route, match);
      }
      return base.fetch(request, env, ctx);
    } catch (e: any) {
      console.error('[agentes]', e?.stack || e?.message || e);
      return Response.json({ ok: false, error: 'Erro interno no sistema de agentes.' }, { status: 500 });
    }
  },
};
