import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  Terminal,
  Webhook,
} from 'lucide-react';
import { getPlanDisplayLabel, resolveTenantPlanTier } from '../../../shared/workflowCatalog';
import type {
  N8nWorkflowExecutionResult,
  WorkflowTenantOption,
  WorkflowValidationResult,
  WorkflowVersionRecord,
} from '../../../types';

interface WorkflowExecutionConsoleProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeTab: 'execucao' | 'n8n' | 'versoes';
  onChangeTab: (tab: 'execucao' | 'n8n' | 'versoes') => void;
  testSubject: string;
  onChangeTestSubject: (v: string) => void;
  testMessage: string;
  onChangeTestMessage: (v: string) => void;
  testTenantId: string;
  onChangeTestTenantId: (v: string) => void;
  testRole: string;
  onChangeTestRole: (v: string) => void;
  tenantsList: WorkflowTenantOption[];
  executing: boolean;
  onExecuteWorkflow: () => void;
  executionResult: N8nWorkflowExecutionResult | null;
  onSelectTraceNode: (nodeId: string) => void;
  webhookUrl: string;
  onChangeWebhookUrl: (v: string) => void;
  onLoadDefaultTemplate: () => void;
  validation: WorkflowValidationResult;
  onJumpToNode: (nodeId: string) => void;
  versions: WorkflowVersionRecord[];
  loadingVersions: boolean;
  onCreateVersionSnapshot: (label: string, isDraft: boolean) => Promise<void>;
  onRestoreVersion: (versionId: string) => Promise<void>;
}

export const WorkflowExecutionConsole: React.FC<WorkflowExecutionConsoleProps> = ({
  collapsed,
  onToggleCollapse,
  activeTab,
  onChangeTab,
  testSubject,
  onChangeTestSubject,
  testMessage,
  onChangeTestMessage,
  testTenantId,
  onChangeTestTenantId,
  testRole,
  onChangeTestRole,
  tenantsList,
  executing,
  onExecuteWorkflow,
  executionResult,
  onSelectTraceNode,
  webhookUrl,
  onChangeWebhookUrl,
  onLoadDefaultTemplate,
  validation,
  onJumpToNode,
  versions,
  loadingVersions,
  onCreateVersionSnapshot,
  onRestoreVersion,
}) => {
  const [versionLabel, setVersionLabel] = useState('');
  const [creatingVersion, setCreatingVersion] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const errorIssues = validation.issues.filter((i) => i.severity === 'error');

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = versionLabel.trim() || `Snapshot ${new Date().toLocaleTimeString('pt-MZ', { hour: '2-digit', minute: '2-digit' })}`;
    setCreatingVersion(true);
    try {
      await onCreateVersionSnapshot(label, true);
      setVersionLabel('');
    } finally {
      setCreatingVersion(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Consola de execução, integração n8n e versões"
      className="shrink-0 border-t border-slate-800 bg-slate-900 text-slate-100 flex flex-col"
    >
      {/* Top Bar of Bottom Console */}
      <div className="px-3 py-1.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 bg-slate-950/75">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onChangeTab('execucao');
              if (collapsed) onToggleCollapse();
            }}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'execucao' && !collapsed
                ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Executar / Registo</span>
            {executionResult && (
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                  executionResult.status === 'success'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {executionResult.durationMs}ms
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeTab('n8n');
              if (collapsed) onToggleCollapse();
            }}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'n8n' && !collapsed
                ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Webhook className="w-3.5 h-3.5" />
            <span>n8n e Saúde do Grafo</span>
            {errorIssues.length > 0 && (
              <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[10px] font-mono">
                {errorIssues.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeTab('versoes');
              if (collapsed) onToggleCollapse();
            }}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'versoes' && !collapsed
                ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Versões ({versions.length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expandir consola inferior' : 'Recolher consola inferior'}
          className="px-2 py-1 rounded-lg text-[11px] text-slate-300 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
        >
          <span>{collapsed ? 'Expandir Consola' : 'Recolher'}</span>
          {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Console Body */}
      {!collapsed && (
        <div className="h-[225px] overflow-y-auto p-3">
          {activeTab === 'execucao' && (
            <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-3 h-full">
              {/* Test Inputs */}
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400">Instituição (Tenant)</label>
                    <select
                      value={testTenantId}
                      onChange={(e) => onChangeTestTenantId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-[11px] text-white"
                    >
                      <option value="global">Global (Plano Plus)</option>
                      {tenantsList.map((t) => {
                        const tier = resolveTenantPlanTier(t.plano_id, t.plano_nome);
                        return (
                          <option key={t.id} value={t.id}>
                            {t.nome} ({getPlanDisplayLabel(tier)})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400">Perfil</label>
                    <select
                      value={testRole}
                      onChange={(e) => onChangeTestRole(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-[11px] text-white"
                    >
                      <option value="tenant_admin">Administrador Escola</option>
                      <option value="secretary">Secretaria</option>
                      <option value="teacher">Professor</option>
                      <option value="student">Estudante</option>
                    </select>
                  </div>
                </div>

                <input
                  type="text"
                  value={testSubject}
                  onChange={(e) => onChangeTestSubject(e.target.value)}
                  placeholder="Assunto do ticket de teste"
                  aria-label="Assunto de teste"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white"
                />

                <div className="flex items-stretch gap-2">
                  <textarea
                    rows={2}
                    value={testMessage}
                    onChange={(e) => onChangeTestMessage(e.target.value)}
                    placeholder="Mensagem do utilizador para simular o fluxo..."
                    aria-label="Mensagem de teste"
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white resize-none"
                  />
                  <button
                    type="button"
                    disabled={executing}
                    onClick={onExecuteWorkflow}
                    className="px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {executing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    <span>Executar Fluxo</span>
                  </button>
                </div>
              </div>

              {/* Execution Trace & Final Output */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 overflow-y-auto space-y-2">
                {!executionResult ? (
                  <p className="text-xs text-slate-400">
                    Clique em <strong className="text-slate-200">Executar Fluxo</strong> para simular o grafo ponta a ponta com a FAQ autorizada e visualizar o trace de cada nó.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
                      <div className="flex items-center gap-2">
                        {executionResult.status === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-rose-400" />
                        )}
                        <span className="text-xs font-bold text-white">
                          {executionResult.status === 'success' ? 'Execução concluída' : 'Execução com erro'} ·{' '}
                          {executionResult.durationMs}ms
                        </span>
                      </div>
                      {executionResult.finalReply && (
                        <span className="text-[11px] font-mono text-indigo-300">
                          Confiança: {Math.round((executionResult.finalReply.confianca || 0) * 100)}% ·{' '}
                          {executionResult.finalReply.escalonar_humano ? 'Escalonar Humano' : 'Resposta Automática'}
                        </span>
                      )}
                    </div>

                    {executionResult.finalReply?.resposta && (
                      <p className="text-xs text-slate-200 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 whitespace-pre-wrap">
                        {executionResult.finalReply.resposta}
                      </p>
                    )}

                    <div className="space-y-1">
                      {executionResult.traces.map((tr) => (
                        <button
                          key={`${tr.nodeId}_${tr.startedAt}`}
                          type="button"
                          onClick={() => onSelectTraceNode(tr.nodeId)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-800 hover:border-indigo-500/50 bg-slate-900/80 flex items-center justify-between gap-2 text-left text-[11px] cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                tr.status === 'success'
                                  ? 'bg-emerald-400'
                                  : tr.status === 'error'
                                  ? 'bg-rose-400'
                                  : 'bg-slate-500'
                              }`}
                            />
                            <span className="font-semibold text-slate-100 truncate">{tr.nodeName}</span>
                            <span className="font-mono text-[10px] text-slate-400 truncate">({tr.nodeType})</span>
                            {tr.branchTaken && (
                              <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-mono">
                                {tr.branchTaken}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {tr.error && <span className="text-rose-300 truncate max-w-[200px]">{tr.error}</span>}
                            <span className="font-mono text-slate-400">{tr.durationMs}ms</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === 'n8n' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* Optional External Webhook URL & Template Reset */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-200">
                    URL Webhook n8n Externa (opcional)
                  </label>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => onChangeWebhookUrl(e.target.value)}
                    placeholder="https://n8n.instituicao.mz/webhook/suporte (opcional)"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-900 text-xs font-mono text-white"
                  />
                  <p className="text-[10px] text-slate-400">
                    Deixe vazio para executar inteiramente no motor visual n8n integrado do SGE.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onLoadDefaultTemplate}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
                  >
                    Carregar Template Padrão n8n
                  </button>
                </div>
              </div>

              {/* Validation Issues List */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2 overflow-y-auto">
                <p className="text-xs font-bold text-white">
                  Diagnóstico do Grafo ({errorIssues.length === 0 ? 'Pronto para activar' : `${errorIssues.length} erros`})
                </p>
                {errorIssues.length === 0 ? (
                  <p className="text-xs text-emerald-300">
                    Todos os nós estão ligados correctamente, sem ciclos nem ramos incompletos.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {errorIssues.map((iss) => (
                      <div
                        key={iss.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
                      >
                        <span>{iss.message}</span>
                        {iss.nodeId && (
                          <button
                            type="button"
                            onClick={() => onJumpToNode(iss.nodeId!)}
                            className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 text-[10px] font-semibold shrink-0 cursor-pointer"
                          >
                            Ver nó
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'versoes' && (
            <div className="space-y-2.5">
              <form onSubmit={handleSaveSnapshot} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={versionLabel}
                  onChange={(e) => setVersionLabel(e.target.value)}
                  placeholder="Nome do ponto de restauro (ex.: Antes de editar prompt)"
                  className="flex-1 min-w-[220px] px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={creatingVersion}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                >
                  {creatingVersion ? 'A guardar...' : 'Criar Snapshot'}
                </button>
              </form>

              {loadingVersions && versions.length === 0 ? (
                <p className="text-xs text-slate-400">A carregar histórico de versões...</p>
              ) : versions.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Nenhuma versão registada ainda. Ao guardar o fluxo ou criar um snapshot, o histórico aparece aqui.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {versions.map((v) => (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-bold text-indigo-300">v{v.version_number}</span>
                          <span className="font-semibold text-white truncate">{v.label}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              v.is_draft
                                ? 'bg-slate-800 text-slate-300'
                                : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            }`}
                          >
                            {v.is_draft ? 'Rascunho' : 'Publicada'}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          {v.workflow?.nodes?.length || 0} nós · {new Date(v.created_at).toLocaleString('pt-MZ')} · {v.created_by}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={restoringId === v.id}
                        onClick={async () => {
                          setRestoringId(v.id);
                          try {
                            await onRestoreVersion(v.id);
                          } finally {
                            setRestoringId(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg border border-slate-700 hover:bg-slate-800 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{restoringId === v.id ? 'A restaurar...' : 'Restaurar'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
