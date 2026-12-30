/** Entrada do Worker: recusa o "Token mobile" (funcionalidade removida) e passa o resto adiante. */
import app from './workerEntry';

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const usesMobileToken = request.headers.has('x-mobile-token') || /^Bearer\s+syse_/i.test(request.headers.get('authorization') || '');
    if (request.method !== 'OPTIONS' && (new URL(request.url).pathname.startsWith('/api/mobile/') || usesMobileToken)) {
      return Response.json({ ok: false, code: 'mobile_token_removed', error: 'O acesso por token mobile foi removido.' }, { status: 410 });
    }
    return app.fetch(request, env, ctx);
  },
};
