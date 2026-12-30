/** Rota `/api/ui-translate` do Worker: traduz textos de interface com Workers AI e guarda-os no D1. */
const MODEL = '@cf/meta/m2m100-1.2b';
const MAX_TEXTS = 35;

export async function handleUiTranslate(request: Request, env: any, isSignedIn: () => Promise<boolean>): Promise<Response> {
  const body: any = await request.json().catch(() => null);
  const lang = String(body?.lang || '');
  const texts: string[] = Array.isArray(body?.texts)
    ? [...new Set<string>(body.texts.filter((t: unknown): t is string => typeof t === 'string' && t.length > 0 && t.length <= 300))].slice(0, MAX_TEXTS)
    : [];
  if (!/^[a-z]{2}$/.test(lang) || lang === 'pt' || !texts.length) {
    return Response.json({ ok: false, error: 'Pedido inválido.' }, { status: 400 });
  }

  await env.DB.prepare('CREATE TABLE IF NOT EXISTS ui_translations (lang TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (lang, source))').run();
  const marks = texts.map(() => '?').join(',');
  const cached = await env.DB.prepare(`SELECT source, target FROM ui_translations WHERE lang = ? AND source IN (${marks})`).bind(lang, ...texts).all();
  const translations: Record<string, string> = {};
  for (const row of cached.results as any[]) translations[row.source] = row.target;

  // Só utilizadores autenticados gastam a quota de IA; os restantes recebem apenas o que já está em cache.
  const missing = texts.filter((t) => !(t in translations));
  if (missing.length && env.AI && (await isSignedIn())) {
    const results = await Promise.allSettled(missing.map((text) => env.AI.run(MODEL, { text, source_lang: 'pt', target_lang: lang })));
    const inserts: any[] = [];
    results.forEach((result, i) => {
      const target = result.status === 'fulfilled' ? String((result.value as any)?.translated_text || '').trim() : '';
      if (!target) return;
      translations[missing[i]] = target;
      inserts.push(env.DB.prepare('INSERT OR REPLACE INTO ui_translations (lang, source, target) VALUES (?, ?, ?)').bind(lang, missing[i], target));
    });
    if (inserts.length) await env.DB.batch(inserts);
  }
  return Response.json({ ok: true, translations });
}
