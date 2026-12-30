/**
 * Traduz o resto da interface (todos os módulos e idiomas) através de `/api/ui-translate`.
 * Só são enviados textos que existem no código (ver scripts/uiStringsPlugin.ts), nunca dados dos utilizadores.
 * O dicionário revisto de `domTranslate.ts` é aplicado primeiro e tem prioridade.
 */
import i18n from './i18n';

const ATTRS = ['title', 'placeholder', 'aria-label'];
const BATCH = 35;
type Saved = { lang: string; original: string; shown: string };

const applied = new WeakMap<Node, Map<string, Saved>>();
const caches = new Map<string, Record<string, string>>();
const pending = new Set<string>();
const asked = new Set<string>();
let known: Set<string> | null = null;
let timer: number | undefined;
let busy = false;

const currentLang = () => (i18n.language || 'pt').slice(0, 2);
const storageKey = (lang: string) => `sge_ui_translations_${lang}`;

function cacheFor(lang: string): Record<string, string> {
  let cache = caches.get(lang);
  if (!cache) {
    try { cache = JSON.parse(localStorage.getItem(storageKey(lang)) || '{}'); } catch { cache = {}; }
    caches.set(lang, cache!);
  }
  return cache!;
}

/** Devolve o novo valor para um texto ou atributo, ou null se ficar como está. */
function next(node: Node, key: string, current: string): string | null {
  const lang = currentLang();
  let value = current;
  const saved = applied.get(node)?.get(key);
  if (saved && saved.shown === current) {
    if (saved.lang === lang) return null;
    value = saved.original;
  }
  if (lang !== 'pt' && known) {
    const [, lead, core, tail] = value.match(/^(\s*)([\s\S]*?)((?:\s*\(\d+\))?(?:\s*\*)?\s*)$/) as RegExpMatchArray;
    const source = core.replace(/\s+/g, ' ');
    if (known.has(source)) {
      const target = cacheFor(lang)[source];
      if (target) {
        const shown = lead + target + tail;
        if (shown !== current) {
          if (!applied.has(node)) applied.set(node, new Map());
          applied.get(node)!.set(key, { lang, original: value, shown });
          return shown;
        }
      } else if (!asked.has(`${lang}|${source}`)) {
        pending.add(source);
        schedule();
      }
    }
  }
  return value === current ? null : value;
}

function apply(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (!node.parentElement || node.parentElement.closest('textarea, script, style, [contenteditable="true"]')) return;
    const value = next(node, '#text', node.nodeValue || '');
    if (value !== null) node.nodeValue = value;
    return;
  }
  if (!(node instanceof Element) || node.matches('script, style')) return;
  for (const name of ATTRS) {
    const current = node.getAttribute(name);
    const value = current === null ? null : next(node, name, current);
    if (value !== null) node.setAttribute(name, value);
  }
  node.childNodes.forEach(apply);
}

function schedule() {
  if (timer === undefined && !busy) timer = window.setTimeout(flush, 200);
}

async function flush() {
  timer = undefined;
  const lang = currentLang();
  const texts = [...pending].slice(0, BATCH);
  if (lang === 'pt' || !texts.length) return;
  busy = true;
  texts.forEach((t) => { pending.delete(t); asked.add(`${lang}|${t}`); });
  try {
    const response = await fetch('/api/ui-translate', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, texts }),
    });
    const data = response.ok ? await response.json() : null;
    if (data?.translations) {
      const cache = Object.assign(cacheFor(lang), data.translations);
      try { localStorage.setItem(storageKey(lang), JSON.stringify(cache)); } catch { /* armazenamento cheio */ }
      apply(document.body);
    }
  } catch { /* sem rede: os textos ficam em português */ }
  busy = false;
  if (pending.size) schedule();
}

async function refresh() {
  pending.clear();
  asked.clear();
  // A lista de textos só é descarregada quando se escolhe outro idioma.
  if (currentLang() !== 'pt' && !known) known = new Set((await import('virtual:ui-strings')).default);
  apply(document.body);
}

export function startAutoTranslation() {
  new MutationObserver((changes) => {
    if (currentLang() === 'pt' || !known) return;
    for (const change of changes) {
      if (change.type === 'childList') change.addedNodes.forEach(apply);
      else apply(change.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  i18n.on('languageChanged', () => void refresh());
  void refresh();
}
