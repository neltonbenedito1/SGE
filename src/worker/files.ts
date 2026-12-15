/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Armazenamento de ficheiros no Cloudflare R2 (binding `FILES`), isolado por tenant.
 * Chave do objecto: `<tenant_id>/<uuid>-<nome-seguro>`.
 */

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ReadableStream | string, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream; httpEtag?: string; size: number; httpMetadata?: { contentType?: string } } | null>;
  delete(key: string): Promise<void>;
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Tipos permitidos. HTML/SVG/JS ficam de fora de propósito (evita XSS servido a partir do domínio da app). */
export const ALLOWED_FILE_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf',
  'text/plain', 'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'audio/mpeg', 'video/mp4',
]);

export function safeFileName(name: string): string {
  const base = String(name || 'ficheiro').split(/[\\/]/).pop() || 'ficheiro';
  const cleaned = base.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').replace(/^\.+/, '').slice(0, 100);
  return cleaned || 'ficheiro';
}

export function tenantSegment(tenantId: string): string {
  const t = String(tenantId || '').replace(/[^\w\-]/g, '');
  if (!t) throw new Error('tenant inválido');
  return t;
}

export function buildKey(tenantId: string, id: string, name: string): string {
  return `${tenantSegment(tenantId)}/${id}-${safeFileName(name)}`;
}

/** Super admin acede a tudo; os restantes só ao prefixo do seu tenant. */
export function canAccessKey(principal: { role: string; tenant_id: string }, key: string): boolean {
  if (!key || key.includes('..') || key.startsWith('/')) return false;
  if (principal.role === 'super_admin') return true;
  const seg = key.split('/')[0];
  return !!principal.tenant_id && seg === principal.tenant_id.replace(/[^\w\-]/g, '');
}
