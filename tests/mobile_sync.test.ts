import { describe, it, expect } from 'vitest';
import {
  normalizeRole, hasModulePermission, canReadCollection, canWriteCollection, linkedStudentIds, scopeDocs,
  sanitizePayload, encodeCursor, decodeCursor, mintFirebaseCustomToken, parseServiceAccount,
} from '../src/lib/mobileSync';

const ctx = (role: string, extra: any = {}) => ({ role: normalizeRole(role), ...extra });

describe('mobileSync authz', () => {
  it('normaliza papéis', () => {
    expect(normalizeRole('Administrador')).toBe('admin');
    expect(normalizeRole('directores')).toBe('director');
    expect(normalizeRole('Encarregado')).toBe('pai');
    expect(normalizeRole('aluno')).toBe('estudante');
    expect(normalizeRole('Professor')).toBe('docente');
  });
  it('estudante e pai só leem', () => {
    expect(canWriteCollection(ctx('estudante'), 'estudantes', 'update', true)).toBe(false);
    expect(canWriteCollection(ctx('pai'), 'pautas', 'create', false)).toBe(false);
    expect(canReadCollection(ctx('estudante'), 'pautas')).toBe(true);
    expect(canReadCollection(ctx('estudante'), 'docentes')).toBe(false);
  });
  it('docente escreve em pautas/assiduidade mas não em escolas', () => {
    expect(canWriteCollection(ctx('docente'), 'assiduidade_logs', 'create', false)).toBe(true);
    expect(canWriteCollection(ctx('docente'), 'escolas', 'update', true)).toBe(false);
    expect(canWriteCollection(ctx('docente'), 'estudantes', 'delete', true)).toBe(false);
  });
  it('users/tenants/idempotency nunca escrevíveis; users nunca legíveis', () => {
    expect(canWriteCollection(ctx('admin'), 'users', 'update', true)).toBe(false);
    expect(canWriteCollection(ctx('admin'), 'tenants', 'update', true)).toBe(false);
    expect(canReadCollection(ctx('admin'), 'users')).toBe(false);
  });
  it('modulo_acessos do utilizador tem prioridade', () => {
    const c = ctx('docente', { user: { modulo_acessos: { pautas: { habilitado: true, acoes: { visualizar: true, criar: false, editar: false } } } } });
    expect(hasModulePermission(c, 'pautas', 'editar')).toBe(false);
    expect(hasModulePermission(c, 'pautas', 'visualizar')).toBe(true);
  });
  it('categorias globais', () => {
    const cats = [{ id: 'x', codigo: 'docente', modulos: { turmas: { habilitado: true, acoes: { visualizar: true, criar: true, editar: false, excluir: false } } } }];
    const c = ctx('docente', { categories: cats });
    expect(canWriteCollection(c, 'turmas', 'create', false)).toBe(true);
    expect(canWriteCollection(c, 'turmas', 'update', true)).toBe(false);
    expect(hasModulePermission(c, 'atividades', 'visualizar')).toBe(false);
  });
  it('financeiro: só perfis financeiros escrevem faturas', () => {
    expect(canWriteCollection(ctx('finance'), 'faturas_estudantes', 'update', true)).toBe(true);
    expect(canWriteCollection(ctx('docente'), 'faturas_estudantes', 'update', true)).toBe(false);
    expect(canWriteCollection(ctx('admin'), 'pagamentos', 'update', true)).toBe(false);
  });
  it('escopo pai/estudante falha fechado', () => {
    const students = [{ id: 's1', pai_email: 'pai@x.com' }, { id: 's2', pai_email: 'outro@x.com' }];
    const c = ctx('pai', { email: 'pai@x.com', userId: 'u1' });
    const linked = linkedStudentIds(c, students);
    expect([...linked]).toEqual(['s1']);
    const pautas = [{ id: 'p1', estudante_id: 's1' }, { id: 'p2', estudante_id: 's2' }];
    expect(scopeDocs(c, 'pautas', pautas, linked).map((d) => d.id)).toEqual(['p1']);
    expect(scopeDocs(c, 'pautas', pautas, new Set()).length).toBe(0);
    expect(scopeDocs(ctx('admin'), 'pautas', pautas, new Set()).length).toBe(2);
  });
  it('sanitiza payload', () => {
    const r = sanitizePayload({ nome: 'A', tenant_id: 'outro', senha: 'x', 'a/b': 1, __x: 1 });
    expect(r.ok && r.value).toEqual({ nome: 'A' });
  });
  it('cursor round-trip', () => {
    const c = { u: '2026-01-01T00:00:00.000Z', n: 'abc ção' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor('lixo!!')).toBeNull();
  });
  it('custom token RS256 verificável', async () => {
    const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const pk = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
    let s = ''; pk.forEach((b) => (s += String.fromCharCode(b)));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(s)}\n-----END PRIVATE KEY-----\n`;
    const sa = parseServiceAccount(JSON.stringify({ client_email: 'a@b.iam.gserviceaccount.com', private_key: pem }))!;
    const jwt = await mintFirebaseCustomToken(sa, 'uid1', { tenant_id: 't1', role: 'docente' }, 1000);
    const [h, p, sig] = jwt.split('.');
    const payload = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/')));
    expect(payload.uid).toBe('uid1');
    expect(payload.claims.tenant_id).toBe('t1');
    const raw = Uint8Array.from(atob(sig.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (sig.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', kp.publicKey, raw, new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });
});
