/** Torna o primeiro carregamento mais leve, sem alterar o aspecto. */
import type { Plugin } from 'vite';

export function perfPlugin(): Plugin {
  return {
    name: 'sge-perf',
    enforce: 'pre',
    // A fonte já é pedida no index.html: o segundo pedido dentro do CSS só atrasava o desenho.
    transform(code, id) {
      if (!id.endsWith('/src/index.css')) return undefined;
      return code.replace(/@import url\('https:\/\/fonts\.googleapis\.com[^']*'\);/, '');
    },
    transformIndexHtml(html) {
      return html
        // O estilo dos mapas deixa de bloquear o primeiro desenho.
        .replace(/(<link rel="stylesheet" href="https:\/\/unpkg\.com\/leaflet[^>]*?)(\s*\/>)/, '$1 media="print" onload="this.media=\'all\'"$2')
        // Ícone vectorial de menos de 1 KB em vez do PNG de 208 KB.
        .replace('<link rel="icon" type="image/png" href="/Logo2.png" />', '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    },
  };
}
