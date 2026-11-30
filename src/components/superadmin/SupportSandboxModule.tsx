/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Módulo "Ambiente de Teste" no Painel de Funcionário.
 * Provisiona uma conta tenant universal isolada por funcionário com
 * permissões totais de leitura, escrita e eliminação (RWD) para testes funcionais.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  FlaskConical,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ArrowLeft,
  AlertTriangle,
  Building2,
} from 'lucide-react';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { auth } from '../../lib/firebase';
import { getCookie } from '../../lib/cookies';
import type { Tenant, TipoInstituicao } from '../../types';
import { ModuleSkeleton } from '../Skeletons';

const TenantPortal = lazyWithRetry(() => import('../TenantPortal'), 'tenant-portal-sandbox');

interface SupportSandboxModuleProps {
  currentUserEmail: string;
  activeTheme?: string;
  onChangeTheme?: (theme: string) => void;
  systemLang?: string;
  onChangeLanguage?: (lang: string) => void;
  showNotification?: (message: string, type?: 'sucesso' | 'erro' | 'info') => void;
  onExit: () => void;
}

const INSTITUTION_PROFILE_OPTIONS: Array<{ value: TipoInstituicao; label: string }> = [
  { value: 'global', label: 'Universal — Todos os Módulos (Classes + Cursos)' },
  { value: 'escola', label: 'Escola Primária e Secundária' },
  { value: 'instituto', label: 'Instituto Técnico-Profissional' },
  { value: 'universidade', label: 'Universidade / Ensino Superior' },
];

async function buildSandboxHeaders(includeJson = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  const csrfToken = getCookie('sysedu_csrf_token') || localStorage.getItem('sysedu_csrf_token') || '';
  const sessId = getCookie('sysedu_session_id') || localStorage.getItem('sysedu_session_id') || '';
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  if (sessId) headers['x-session-id'] = sessId;
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    } catch {}
  }
  return headers;
}

export const SupportSandboxModule: React.FC<SupportSandboxModuleProps> = ({
  currentUserEmail,
  activeTheme,
  onChangeTheme,
  systemLang = 'pt',
  onChangeLanguage,
  showNotification,
  onExit,
}) => {
  const [sandboxTenant, setSandboxTenant] = useState<Tenant | null>(null);
  const [institutionType, setInstitutionType] = useState<TipoInstituicao>('global');
  const [loading, setLoading] = useState(true);
  const [updatingType, setUpdatingType] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [sandboxMountKey, setSandboxMountKey] = useState(1);

  const ensureSandbox = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const headers = await buildSandboxHeaders(true);
      const res = await fetch('/api/superadmin/assistant/test-environment/ensure', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível preparar o ambiente de teste isolado.');
      }
      const ensured = data.tenant as Tenant;
      setSandboxTenant(ensured);
      setInstitutionType((ensured.tipoInstituicao as TipoInstituicao) || 'global');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Falha ao inicializar ambiente de teste.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void ensureSandbox();
  }, [ensureSandbox]);

  const handleChangeInstitutionType = async (nextType: TipoInstituicao) => {
    if (!sandboxTenant || nextType === institutionType) return;
    setUpdatingType(true);
    setErrorMsg('');
    try {
      const headers = await buildSandboxHeaders(true);
      const res = await fetch('/api/superadmin/assistant/test-environment/type', {
        method: 'PATCH',
        headers,
        credentials: 'include',
        body: JSON.stringify({ tipoInstituicao: nextType }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível alterar o perfil institucional.');
      }
      setSandboxTenant(data.tenant as Tenant);
      setInstitutionType(nextType);
      showNotification?.('Perfil institucional do ambiente de teste actualizado.', 'sucesso');
    } catch (err: any) {
      showNotification?.(err?.message || 'Erro ao alterar perfil institucional.', 'erro');
    } finally {
      setUpdatingType(false);
    }
  };

  const handleConfirmReset = async () => {
    setResetting(true);
    setErrorMsg('');
    try {
      const headers = await buildSandboxHeaders(true);
      const res = await fetch('/api/superadmin/assistant/test-environment/reset', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ tipoInstituicao: institutionType }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Falha ao reiniciar ambiente de teste.');
      }
      setSandboxTenant(data.tenant as Tenant);
      setSandboxMountKey((prev) => prev + 1);
      setShowResetConfirm(false);
      showNotification?.(
        `Ambiente de teste reiniciado com sucesso (${Number(data.deletedRecords || 0)} registos removidos).`,
        'sucesso'
      );
    } catch (err: any) {
      showNotification?.(err?.message || 'Erro ao reiniciar ambiente de teste.', 'erro');
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return <ModuleSkeleton title="A preparar ambiente de teste isolado..." rows={6} />;
  }

  if (errorMsg || !sandboxTenant) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/50 p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            Erro ao abrir Ambiente de Teste
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {errorMsg || 'Ambiente indisponível neste momento.'}
          </p>
        </div>
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => void ensureSandbox()}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Tentar Novamente
          </button>
          <button
            type="button"
            onClick={onExit}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Voltar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Sandbox Control Toolbar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-xs font-bold">
            <FlaskConical className="w-3.5 h-3.5" />
            Ambiente de Teste Isolado
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Permissões RWD Totais
          </span>
          <span
            className="text-[11px] font-mono text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 tabular-nums"
            title="Identificador exclusivo isolado para esta conta de funcionário"
          >
            {sandboxTenant.id}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5">
            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="font-semibold hidden sm:inline">Perfil:</span>
            <select
              value={institutionType}
              disabled={updatingType || resetting}
              onChange={(e) => void handleChangeInstitutionType(e.target.value as TipoInstituicao)}
              className="bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
              aria-label="Perfil institucional do ambiente de teste"
            >
              {INSTITUTION_PROFILE_OPTIONS.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            disabled={resetting}
            onClick={() => setShowResetConfirm(true)}
            className="px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-amber-800 dark:text-amber-200 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
            Reiniciar Ambiente
          </button>

          <button
            type="button"
            onClick={onExit}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Voltar ao Painel
          </button>
        </div>
      </div>

      {/* Embedded Universal Tenant Portal */}
      <React.Suspense fallback={<ModuleSkeleton title="A carregar portal completo de testes..." rows={8} />}>
        <TenantPortal
          key={`${sandboxTenant.id}_${sandboxMountKey}`}
          sandboxMode={true}
          sandboxInstitutionType={institutionType}
          currentTenantId={sandboxTenant.id}
          currentUserRole="admin"
          currentUserEmail={currentUserEmail}
          onLogout={onExit}
          activeTheme={activeTheme}
          onChangeTheme={onChangeTheme}
          systemLang={systemLang}
          onChangeLanguage={onChangeLanguage}
        />
      </React.Suspense>

      {/* Confirmation Modal for Sandbox Reset */}
      {showResetConfirm && (
        <div className="fixed inset-0 z-[1200] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Reiniciar Ambiente de Teste
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Todos os dados criados dentro do seu ambiente isolado (
                  <span className="font-mono font-semibold">{sandboxTenant.id}</span>) serão apagados e o ambiente voltará ao estado inicial limpo. As contas de clientes reais não serão afectadas.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={resetting}
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleConfirmReset()}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
                {resetting ? 'A reiniciar...' : 'Confirmar Reinício'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
