/**
 * Recolhe, ao compilar, todos os textos de interface escritos no código (módulo virtual `virtual:ui-strings`).
 * Só estes textos são enviados para tradução: nomes e outros dados dos utilizadores nunca saem do browser.
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import type { Plugin } from 'vite';

const ATTRS = /^(title|placeholder|aria-label|label|alt|subtitle|description|message|text|helperText|emptyMessage)$/;
const PROPS = /^(label|title|name|nome|desc|description|descricao|subtitle|message|text|placeholder|hint|header)$/;
const CALLS = /^(t|translate|alert|confirm|(set|show)[A-Za-z]*(Error|Success|Message|Toast|Msg|Feedback|Status|Notification)|showToast|addToast|notify)$/;

export function extractUiStrings(srcDir: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text.length < 2 || text.length > 300 || !/\p{L}{2}/u.test(text)) return;
    // Exclui identificadores, classes CSS, caminhos e endereços.
    if (/^[a-z0-9_.:/-]+$/.test(text) || /https?:\/\/|^\/|@\w+\.|[{}<>]|=>|(^| )(bg|text|border|px|py|flex|rounded)-/.test(text)) return;
    found.add(text);
  };
  const visit = (node: ts.Node, ui: boolean) => {
    if (ts.isJsxText(node)) add(node.text);
    else if (ts.isStringLiteralLike(node) && ui) add(node.text);
    if (ts.isJsxAttribute(node)) ui = ATTRS.test(node.name.getText());
    else if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) ui = true;
    else if (ts.isPropertyAssignment(node)) ui = PROPS.test(node.name.getText());
    else if (ts.isCallExpression(node)) ui = CALLS.test(node.expression.getText());
    else if (ts.isBinaryExpression(node) && /^(===|!==|==|!=)$/.test(node.operatorToken.getText())) ui = false;
    ts.forEachChild(node, (child) => visit(child, ui));
  };
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(file) && !/(locales|worker|\.test\.)/.test(file)) {
        visit(ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true), false);
      }
    }
  };
  walk(srcDir);
  return [...found];
}

export function uiStringsPlugin(): Plugin {
  const id = 'virtual:ui-strings';
  return {
    name: 'ui-strings',
    resolveId: (source) => (source === id ? '\0' + id : undefined),
    load(resolved) {
      if (resolved !== '\0' + id) return undefined;
      return `export default ${JSON.stringify(extractUiStrings(path.resolve(process.cwd(), 'src')))};`;
    },
  };
}
