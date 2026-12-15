import { describe, it, expect } from 'vitest';
import { buildKey, canAccessKey, safeFileName, tenantSegment, ALLOWED_FILE_TYPES } from '../src/worker/files';

describe('R2 files', () => {
  it('sanitiza nomes e impede path traversal', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('Relatório final.pdf')).toBe('Relatorio_final.pdf');
    expect(safeFileName('')).toBe('ficheiro');
  });
  it('constrói chave com prefixo de tenant', () => {
    expect(buildKey('escola-1', 'ab12', 'a b.pdf')).toBe('escola-1/ab12-a_b.pdf');
    expect(() => tenantSegment('///')).toThrow();
  });
  it('isola tenants', () => {
    const p = { role: 'admin', tenant_id: 'escola-1' };
    expect(canAccessKey(p, 'escola-1/x-a.pdf')).toBe(true);
    expect(canAccessKey(p, 'escola-2/x-a.pdf')).toBe(false);
    expect(canAccessKey(p, 'escola-1/../escola-2/x')).toBe(false);
    expect(canAccessKey({ role: 'super_admin', tenant_id: 'super-admin' }, 'escola-2/x-a.pdf')).toBe(true);
    expect(canAccessKey({ role: 'admin', tenant_id: '' }, '/x')).toBe(false);
  });
  it('não permite tipos activos', () => {
    expect(ALLOWED_FILE_TYPES.has('text/html')).toBe(false);
    expect(ALLOWED_FILE_TYPES.has('image/svg+xml')).toBe(false);
    expect(ALLOWED_FILE_TYPES.has('application/pdf')).toBe(true);
  });
});
