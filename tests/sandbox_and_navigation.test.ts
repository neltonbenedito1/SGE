import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  normalizeTenantTab,
  normalizeSuperAdminTab,
  isProductionTenantRecord,
} from '../src/lib/portalNavigation';

const store = new Map<string, Map<string, any>>();

function getColMap(col: string): Map<string, any> {
  let m = store.get(col);
  if (!m) {
    m = new Map<string, any>();
    store.set(col, m);
  }
  return m;
}

function makeDocRef(col: string, id: string): any {
  return {
    id,
    path: `${col}/${id}`,
    async get() {
      const data = getColMap(col).get(id);
      return {
        id,
        exists: data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    async set(data: any, options?: { merge?: boolean }) {
      const m = getColMap(col);
      if (options?.merge && m.has(id)) {
        m.set(id, { ...m.get(id), ...structuredClone(data) });
      } else {
        m.set(id, structuredClone(data));
      }
    },
    async update(data: any) {
      const m = getColMap(col);
      const prev = m.get(id) || {};
      m.set(id, { ...prev, ...structuredClone(data) });
    },
    async delete() {
      getColMap(col).delete(id);
    },
  };
}

function makeQuery(
  col: string,
  filters: Array<{ field: string; op: string; val: any }> = [],
  maxLimit?: number
): any {
  return {
    where(field: string, op: string, val: any) {
      return makeQuery(col, [...filters, { field, op, val }], maxLimit);
    },
    limit(n: number) {
      return makeQuery(col, filters, n);
    },
    doc(id?: string) {
      const docId = id || `auto_${col}_${getColMap(col).size + 1}`;
      return makeDocRef(col, docId);
    },
    async add(data: any) {
      const docId = `auto_${col}_${getColMap(col).size + 1}`;
      const ref = makeDocRef(col, docId);
      await ref.set(data);
      return ref;
    },
    async get() {
      const m = getColMap(col);
      let entries = Array.from(m.entries()).filter(([, val]) =>
        filters.every((f) => {
          const v = val?.[f.field];
          if (f.op === '==') return v === f.val;
          return true;
        })
      );
      if (typeof maxLimit === 'number') {
        entries = entries.slice(0, maxLimit);
      }
      return {
        empty: entries.length === 0,
        size: entries.length,
        docs: entries.map(([docId, val]) => ({
          id: docId,
          exists: true,
          data: () => structuredClone(val),
          ref: makeDocRef(col, docId),
        })),
      };
    },
  };
}

const mockDb: any = {
  collection: (col: string) => makeQuery(col),
  batch: () => {
    const ops: Array<() => Promise<void>> = [];
    return {
      delete(ref: any) {
        ops.push(() => ref.delete());
      },
      set(ref: any, data: any, options?: any) {
        ops.push(() => ref.set(data, options));
      },
      async commit() {
        for (const op of ops) {
          await op();
        }
      },
    };
  },
};

vi.mock('../server/middleware/auth', () => ({
  getFirestoreInstance: () => mockDb,
}));

vi.mock('../server/security/audit', () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

import {
  buildSandboxTenantId,
  getExpectedSandboxTenantId,
  isSandboxTenantOwnedByContext,
  ensureEmployeeSandbox,
  updateEmployeeSandboxInstitutionType,
  resetEmployeeSandbox,
} from '../server/services/supportSandboxService';
import type { SupportAuthContext } from '../server/middleware/supportAuth';

describe('portalNavigation helpers (account switch & tenant filtering)', () => {
  it('rejeita separadores de outro portal ao normalizar TenantPortal', () => {
    expect(normalizeTenantTab('assistant_overview')).toBe('dashboard');
    expect(normalizeTenantTab('sandbox_test')).toBe('dashboard');
    expect(normalizeTenantTab('tenants')).toBe('dashboard');
    expect(normalizeTenantTab('faq_overview')).toBe('dashboard');
    expect(normalizeTenantTab(null)).toBe('dashboard');
    expect(normalizeTenantTab('estudantes')).toBe('estudantes');
    expect(normalizeTenantTab('configuracao')).toBe('configuracao');
  });

  it('normaliza separadores do SuperAdminPortal por função (superadmin vs suporte)', () => {
    // Funcionário de suporte só acede ao painel do assistente, ambiente de teste e FAQ se permitido
    expect(
      normalizeSuperAdminTab('dashboard', { isSupportStaffOnly: true, canManageFaq: false })
    ).toBe('assistant_overview');
    expect(
      normalizeSuperAdminTab('tenants', { isSupportStaffOnly: true, canManageFaq: false })
    ).toBe('assistant_overview');
    expect(
      normalizeSuperAdminTab('sandbox_test', { isSupportStaffOnly: true, canManageFaq: false })
    ).toBe('sandbox_test');
    expect(
      normalizeSuperAdminTab('faq_questions', { isSupportStaffOnly: true, canManageFaq: false })
    ).toBe('assistant_overview');
    expect(
      normalizeSuperAdminTab('faq_questions', { isSupportStaffOnly: true, canManageFaq: true })
    ).toBe('faq_questions');

    // SuperAdmin volta ao dashboard se vier de uma tab inválida de tenant
    expect(
      normalizeSuperAdminTab('estudantes', { isSupportStaffOnly: false, canManageFaq: true })
    ).toBe('dashboard');
    expect(
      normalizeSuperAdminTab('tenants', { isSupportStaffOnly: false, canManageFaq: true })
    ).toBe('tenants');
  });

  it('filtra contas sandbox, canceladas e apagadas dos dados de produção', () => {
    expect(isProductionTenantRecord({ id: 'tenant_1', status: 'ativo' })).toBe(true);
    expect(
      isProductionTenantRecord({ id: 'sandbox_staff_emp1', status: 'ativo', is_sandbox: true })
    ).toBe(false);
    expect(
      isProductionTenantRecord({ id: 'sandbox_staff_emp2', status: 'ativo' })
    ).toBe(false);
    expect(
      isProductionTenantRecord({ id: 'tenant_2', status: 'cancelado' })
    ).toBe(false);
    expect(
      isProductionTenantRecord({ id: 'tenant_3', status: 'ativo', deleted_at: '2026-01-01' })
    ).toBe(false);
  });
});

describe('supportSandboxService (isolamento por funcionário e reinício seguro)', () => {
  const defaultSchedule = {
    ativo: true,
    timezone: 'Africa/Maputo',
    dias: [{ dia: 'seg' as const, ativo: true, inicio: '08:00', fim: '17:00' }],
  };
  const defaultRules = {
    auto_atribuir: true,
    apenas_horario: false,
    prioridade_atribuicao: 50,
    categorias_especialidade: [],
  };

  const defaultPermissions = {
    visualizar: true,
    responder: true,
    transferir: true,
    encerrar: false,
    consultar_historico: true,
    historico_escopo: 'proprio' as const,
    consultar_analytics: true,
    gerir_funcionarios: false,
    configurar_ia: false,
    gerir_faq: false,
  };

  const staffA: SupportAuthContext = {
    caller: {
      uid: 'uid-staff-a',
      tenant_id: 'global',
      email: 'ana@sysedu.mz',
      role: 'suporte',
      nome: 'Ana Silva',
    },
    isSuperAdmin: false,
    permissions: defaultPermissions,
    authorizedDepartmentIds: ['dep_geral'],
    agent: {
      id: 'agent_ana',
      uid: 'uid-staff-a',
      tenant_id: 'global',
      tipo: 'humano',
      nome: 'Ana Silva',
      email: 'ana@sysedu.mz',
      departamento_id: 'dep_geral',
      departamentos_autorizados: ['dep_geral'],
      funcao: 'assistente',
      estado: 'activo',
      disponibilidade: 'online',
      limite_simultaneo: 10,
      carga_actual: 0,
      horario_atendimento: defaultSchedule,
      regras_atribuicao: defaultRules,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      created_by: 'sa',
      updated_by: 'sa',
    },
  };

  const staffB: SupportAuthContext = {
    caller: {
      uid: 'uid-staff-b',
      tenant_id: 'global',
      email: 'bruno@sysedu.mz',
      role: 'suporte',
      nome: 'Bruno Costa',
    },
    isSuperAdmin: false,
    permissions: defaultPermissions,
    authorizedDepartmentIds: ['dep_geral'],
    agent: {
      id: 'agent_bruno',
      uid: 'uid-staff-b',
      tenant_id: 'global',
      tipo: 'humano',
      nome: 'Bruno Costa',
      email: 'bruno@sysedu.mz',
      departamento_id: 'dep_geral',
      departamentos_autorizados: ['dep_geral'],
      funcao: 'assistente',
      estado: 'activo',
      disponibilidade: 'online',
      limite_simultaneo: 10,
      carga_actual: 0,
      horario_atendimento: defaultSchedule,
      regras_atribuicao: defaultRules,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      created_by: 'sa',
      updated_by: 'sa',
    },
  };

  const superAdminCtx: SupportAuthContext = {
    caller: {
      uid: 'uid-sa',
      tenant_id: 'global',
      email: 'sa@sysedu.mz',
      role: 'super_admin',
      nome: 'Super Admin',
    },
    isSuperAdmin: true,
    permissions: {
      ...defaultPermissions,
      encerrar: true,
      historico_escopo: 'todos',
      gerir_funcionarios: true,
      configurar_ia: true,
      gerir_faq: true,
    },
    authorizedDepartmentIds: [],
    agent: null,
  };

  beforeEach(() => {
    store.clear();
  });

  it('gera identificadores determinísticos e isolados por funcionário', () => {
    const idA = getExpectedSandboxTenantId(staffA);
    const idB = getExpectedSandboxTenantId(staffB);

    expect(idA).toBe('sandbox_staff_agent_ana');
    expect(idB).toBe('sandbox_staff_agent_bruno');
    expect(idA).not.toBe(idB);
    expect(buildSandboxTenantId('uid@custom/12')).toBe('sandbox_staff_uid_custom_12');
  });

  it('impede acesso cruzado ao sandbox de outro funcionário', () => {
    const idA = getExpectedSandboxTenantId(staffA);
    const idB = getExpectedSandboxTenantId(staffB);

    expect(isSandboxTenantOwnedByContext(idA, staffA)).toBe(true);
    expect(isSandboxTenantOwnedByContext(idA, staffB)).toBe(false);
    expect(isSandboxTenantOwnedByContext(idB, staffA)).toBe(false);
    expect(isSandboxTenantOwnedByContext('tenant_producao_real', staffA)).toBe(false);
    expect(isSandboxTenantOwnedByContext(idA, superAdminCtx)).toBe(true);
  });

  it('provisiona sandbox universal com configuração inicial e altera tipo institucional', async () => {
    const res1 = await ensureEmployeeSandbox(staffA);
    expect(res1.created).toBe(true);
    expect(res1.tenant.id).toBe('sandbox_staff_agent_ana');
    expect(res1.tenant.is_sandbox).toBe(true);
    expect(res1.tenant.tipoInstituicao).toBe('global');
    expect(res1.tenant.plano_id).toBe('plano-plus');
    expect(res1.config.tenant_id).toBe('sandbox_staff_agent_ana');

    const res2 = await ensureEmployeeSandbox(staffA);
    expect(res2.created).toBe(false);

    const updated = await updateEmployeeSandboxInstitutionType(staffA, 'universidade');
    expect(updated.tenant.tipoInstituicao).toBe('universidade');
  });

  it('reinicia apenas dados do sandbox do funcionário sem apagar contas globais nem outro funcionário', async () => {
    await ensureEmployeeSandbox(staffA);
    await ensureEmployeeSandbox(staffB);

    // Dados criados por Staff A no seu sandbox
    await mockDb.collection('estudantes').doc('est_a1').set({
      id: 'est_a1',
      tenant_id: 'sandbox_staff_agent_ana',
      nome: 'Aluno Teste A',
    });
    // Dados criados por Staff B no seu sandbox (não podem ser afetados)
    await mockDb.collection('estudantes').doc('est_b1').set({
      id: 'est_b1',
      tenant_id: 'sandbox_staff_agent_bruno',
      nome: 'Aluno Teste B',
    });
    // Conta global de suporte (não pode nunca ser eliminada)
    await mockDb.collection('users').doc('staff_user_a').set({
      id: 'staff_user_a',
      tenant_id: 'sandbox_staff_agent_ana',
      tipo: 'suporte',
      email: 'ana@sysedu.mz',
    });
    // Utilizador simulado criado dentro do sandbox (deve ser removido no reset)
    await mockDb.collection('users').doc('sandbox_est_user').set({
      id: 'sandbox_est_user',
      tenant_id: 'sandbox_staff_agent_ana',
      tipo: 'estudante',
      email: 'aluno@teste.mz',
    });

    const resetResult = await resetEmployeeSandbox(staffA, 'global');
    expect(resetResult.deletedRecords).toBeGreaterThanOrEqual(3);
    expect(resetResult.tenant.id).toBe('sandbox_staff_agent_ana');
    expect(resetResult.tenant.tipoInstituicao).toBe('global');

    const studentA = await mockDb.collection('estudantes').doc('est_a1').get();
    const studentB = await mockDb.collection('estudantes').doc('est_b1').get();
    const globalStaffUser = await mockDb.collection('users').doc('staff_user_a').get();
    const sandboxStudentUser = await mockDb.collection('users').doc('sandbox_est_user').get();

    expect(studentA.exists).toBe(false);
    expect(studentB.exists).toBe(true);
    expect(globalStaffUser.exists).toBe(true);
    expect(sandboxStudentUser.exists).toBe(false);
  });
});
