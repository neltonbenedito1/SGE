/** Entrada do Worker: recusa o "Token mobile" (funcionalidade removida) e passa o resto adiante. */
import app from './workerEntry';
import { handleUiTranslate } from './uiTranslate';

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const usesMobileToken = request.headers.has('x-mobile-token') || /^Bearer\s+syse_/i.test(request.headers.get('authorization') || '');
    if (request.method !== 'OPTIONS' && (new URL(request.url).pathname.startsWith('/api/mobile/') || usesMobileToken)) {
      return Response.json({ ok: false, code: 'mobile_token_removed', error: 'O acesso por token mobile foi removido.' }, { status: 410 });
    }
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/api/ui-translate' && env.DB) {
      return handleUiTranslate(request, env, async () => {
        const headers = { cookie: request.headers.get('cookie') || '', authorization: request.headers.get('authorization') || '' };
        return (await app.fetch(new Request(new URL('/api/auth/session/verify', url), { headers }), env, ctx)).ok;
      });
    }
    return app.fetch(request, env, ctx);
  },
};
