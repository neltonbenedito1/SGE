/** Provisionamento das credenciais de acesso (palavra-passe temporária) de utilizadores da instituição. */
import { getAuthHeaders } from './session';

export interface ProvisionParams {
  email: string;
  password: string;
  role: string;
  nome?: string;
  /** Apenas para super administradores. Os restantes perfis usam a sua própria instituição. */
  tenantId?: string;
}

/** Devolve true quando as credenciais ficaram definidas no servidor. Nunca lança: o cadastro do perfil já foi feito. */
export async function provisionCredentials(params: ProvisionParams): Promise<boolean> {
  const email = String(params.email || '').trim().toLowerCase();
  if (!email || !params.password) return false;
  try {
    const res = await fetch('/api/auth/credentials/provision', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ email, password: params.password, role: params.role, nome: params.nome, targetTenantId: params.tenantId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
