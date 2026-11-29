import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Lock,
  PanelLeftClose,
  Plus,
  Plug,
  Power,
  Search,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import {
  WORKFLOW_CATEGORIES,
  WORKFLOW_NODE_CATALOG,
  getPlanDisplayLabel,
  isNodeAllowedForPlan,
  type WorkflowNodeCatalogItem,
} from '../../../shared/workflowCatalog';
import { WorkflowIcon } from './WorkflowIcon';
import type {
  N8nWorkflowNodeCategory,
  N8nWorkflowNodeType,
  TenantPlanTier,
  TenantPluginRecord,
  TenantWebhookCreatedResult,
  TenantWebhookRecord,
} from '../../../types';

interface WorkflowPaletteSidebarProps {
  tenantPlanTier: TenantPlanTier;
  onCollapse: () => void;
  onAddNode: (type: N8nWorkflowNodeType, extraParams?: Record<string, any>, customName?: string) => void;
  webhooks: TenantWebhookRecord[];
  plugins: TenantPluginRecord[];
  loadingResources: boolean;
  onCreateWebhook: (payload: {
    nome: string;
    direcao: 'entrada' | 'saida';
    url?: string;
    descricao?: string;
  }) => Promise<TenantWebhookCreatedResult | null>;
  onToggleWebhook: (webhook: TenantWebhookRecord) => Promise<void>;
  onDeleteWebhook: (webhookId: string) => Promise<void>;
  onCreatePlugin: (payload: {
    nome: string;
    tipo: TenantPluginRecord['tipo'];
    endpoint_url?: string;
    versao?: string;
    descricao?: string;
  }) => Promise<TenantPluginRecord | null>;
  onTogglePlugin: (plugin: TenantPluginRecord) => Promise<void>;
  onDeletePlugin: (pluginId: string) => Promise<void>;
}

const PLUGIN_TYPE_LABELS: Record<TenantPluginRecord['tipo'], string> = {
  webhook_connector: 'Conector Webhook',
  google_sheets: 'Google Sheets',
  whatsapp_gateway: 'Gateway WhatsApp/SMS',
  crm_sync: 'Sincronização CRM',
  custom_api: 'API Personalizada',
};

export const WorkflowPaletteSidebar: React.FC<WorkflowPaletteSidebarProps> = ({
  tenantPlanTier,
  onCollapse,
  onAddNode,
  webhooks,
  plugins,
  loadingResources,
  onCreateWebhook,
  onToggleWebhook,
  onDeleteWebhook,
  onCreatePlugin,
  onTogglePlugin,
  onDeletePlugin,
}) => {
  const [search, setSearch] = useState('');
  const [openCategories, setOpenCategories] = useState<Record<N8nWorkflowNodeCategory, boolean>>({
    trigger: true,
    logic: true,
    ai: true,
    knowledge: true,
    action: false,
    integration: false,
    utility: false,
  });
  const [showWebhooksSection, setShowWebhooksSection] = useState(true);
  const [showPluginsSection, setShowPluginsSection] = useState(true);

  // Quick Add Webhook Modal
  const [webhookModalOpen, setWebhookModalOpen] = useState(false);
  const [whName, setWhName] = useState('');
  const [whDirection, setWhDirection] = useState<'entrada' | 'saida'>('entrada');
  const [whUrl, setWhUrl] = useState('');
  const [whDesc, setWhDesc] = useState('');
  const [whSubmitting, setWhSubmitting] = useState(false);
  const [whError, setWhError] = useState('');
  const [createdSecretOnce, setCreatedSecretOnce] = useState<{ secret: string; url: string; nome: string } | null>(
    null
  );
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Quick Add Plugin Modal
  const [pluginModalOpen, setPluginModalOpen] = useState(false);
  const [plName, setPlName] = useState('');
  const [plType, setPlType] = useState<TenantPluginRecord['tipo']>('custom_api');
  const [plEndpoint, setPlEndpoint] = useState('');
  const [plVersion, setPlVersion] = useState('1.0.0');
  const [plDesc, setPlDesc] = useState('');
  const [plSubmitting, setPlSubmitting] = useState(false);
  const [plError, setPlError] = useState('');

  const normalizedQuery = search.trim().toLowerCase();

  const groupedCatalog = useMemo(() => {
    const map: Record<N8nWorkflowNodeCategory, WorkflowNodeCatalogItem[]> = {
      trigger: [],
      logic: [],
      ai: [],
      knowledge: [],
      action: [],
      integration: [],
      utility: [],
    };
    for (const item of WORKFLOW_NODE_CATALOG) {
      if (normalizedQuery) {
        const hay = `${item.label} ${item.subtitle} ${item.description} ${item.type}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) continue;
      }
      map[item.category].push(item);
    }
    return map;
  }, [normalizedQuery]);

  const filteredWebhooks = useMemo(() => {
    if (!normalizedQuery) return webhooks;
    return webhooks.filter((w) =>
      `${w.nome} ${w.direcao} ${w.url} ${w.descricao || ''}`.toLowerCase().includes(normalizedQuery)
    );
  }, [webhooks, normalizedQuery]);

  const filteredPlugins = useMemo(() => {
    if (!normalizedQuery) return plugins;
    return plugins.filter((p) =>
      `${p.nome} ${p.tipo} ${p.endpoint_url || ''} ${p.descricao || ''}`.toLowerCase().includes(normalizedQuery)
    );
  }, [plugins, normalizedQuery]);

  const toggleCategory = (catId: N8nWorkflowNodeCategory) => {
    setOpenCategories((prev) => ({ ...prev, [catId]: !prev[catId] }));
  };

  const handleDragStart = (
    e: React.DragEvent,
    type: N8nWorkflowNodeType,
    allowed: boolean,
    extraParams?: Record<string, any>
  ) => {
    if (!allowed) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData('application/sge-workflow-node', JSON.stringify({ type, extraParams }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleWebhookSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim()) {
      setWhError('Indique o nome do webhook.');
      return;
    }
    if (whDirection === 'saida' && !whUrl.trim().startsWith('https://')) {
      setWhError('Webhooks de saída exigem um endereço HTTPS válido.');
      return;
    }
    setWhSubmitting(true);
    setWhError('');
    try {
      const created = await onCreateWebhook({
        nome: whName.trim(),
        direcao: whDirection,
        url: whDirection === 'saida' ? whUrl.trim() : undefined,
        descricao: whDesc.trim(),
      });
      if (created) {
        setCreatedSecretOnce({
          secret: created.secret_once,
          url: created.item.url,
          nome: created.item.nome,
        });
        setWhName('');
        setWhUrl('');
        setWhDesc('');
      }
    } catch (err: any) {
      setWhError(err?.message || 'Não foi possível criar o webhook.');
    } finally {
      setWhSubmitting(false);
    }
  };

  const handlePluginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plName.trim()) {
      setPlError('Indique o nome do plugin ou extensão.');
      return;
    }
    setPlSubmitting(true);
    setPlError('');
    try {
      const created = await onCreatePlugin({
        nome: plName.trim(),
        tipo: plType,
        endpoint_url: plEndpoint.trim() || undefined,
        versao: plVersion.trim() || '1.0.0',
        descricao: plDesc.trim(),
      });
      if (created) {
        setPluginModalOpen(false);
        setPlName('');
        setPlEndpoint('');
        setPlDesc('');
      }
    } catch (err: any) {
      setPlError(err?.message || 'Não foi possível registar o plugin.');
    } finally {
      setPlSubmitting(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Paleta de recursos e integrações n8n"
      className="flex flex-col h-full min-h-0 bg-slate-900 border-r border-slate-800 text-slate-100 select-none"
    >
      {/* Header */}
      <div className="shrink-0 px-3 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-bold text-white truncate">Biblioteca de Recursos</p>
          <p className="text-[10px] text-slate-400 truncate">
            Plano activo: <span className="text-indigo-300 font-semibold">{getPlanDisplayLabel(tenantPlanTier)}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          aria-label="Recolher paleta de recursos"
          title="Recolher paleta"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Real-Time Search */}
      <div className="shrink-0 p-2.5 border-b border-slate-800">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Pesquisar nós, webhooks, plugins..."
            aria-label="Pesquisar recursos da paleta"
            className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Limpar pesquisa"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Palette Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
        {WORKFLOW_CATEGORIES.map((cat) => {
          const items = groupedCatalog[cat.id];
          if (items.length === 0) return null;
          const isOpen = normalizedQuery ? true : openCategories[cat.id];

          return (
            <div key={cat.id} className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden">
              <button
                type="button"
                onClick={() => toggleCategory(cat.id)}
                aria-expanded={isOpen}
                className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: cat.accentHex }} />
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200 truncate">
                    {cat.label}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10px] font-mono text-slate-400">{items.length}</span>
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </div>
              </button>

              {isOpen && (
                <div className="px-2 pb-2 space-y-1.5">
                  {items.map((item) => {
                    const allowed = isNodeAllowedForPlan(item, tenantPlanTier);
                    const requiredPlanLabel = getPlanDisplayLabel(item.minPlan);

                    return (
                      <div
                        key={item.type}
                        role="button"
                        tabIndex={0}
                        draggable={allowed}
                        onDragStart={(e) => handleDragStart(e, item.type, allowed)}
                        onClick={() => {
                          if (allowed) onAddNode(item.type);
                        }}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && allowed) {
                            e.preventDefault();
                            onAddNode(item.type);
                          }
                        }}
                        title={
                          allowed
                            ? `Clique ou arraste para adicionar: ${item.label}`
                            : `Disponível no ${requiredPlanLabel}`
                        }
                        aria-disabled={!allowed}
                        className={`group relative rounded-lg border px-2.5 py-2 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                          allowed
                            ? 'border-slate-800 bg-slate-900/90 hover:border-indigo-500/60 hover:bg-slate-800/80 cursor-grab active:cursor-grabbing'
                            : 'border-slate-800/70 bg-slate-950/60 opacity-60 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <div className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${cat.iconBgClass}`}>
                            <WorkflowIcon iconKey={item.iconKey} className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs font-semibold text-slate-100 truncate">{item.label}</span>
                              {!allowed && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9px] font-semibold shrink-0"
                                  title={`Disponível no ${requiredPlanLabel}`}
                                >
                                  <Lock className="w-2.5 h-2.5" />
                                  <span>{requiredPlanLabel}</span>
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-slate-400 leading-snug line-clamp-2 mt-0.5">
                              {item.description}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {/* Configured Tenant Webhooks Section */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden">
          <div className="px-2.5 py-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowWebhooksSection((v) => !v)}
              aria-expanded={showWebhooksSection}
              className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
            >
              <Webhook className="w-3.5 h-3.5 text-pink-400 shrink-0" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200 truncate">Webhooks</span>
              <span className="text-[10px] font-mono text-slate-400">({filteredWebhooks.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatedSecretOnce(null);
                setWhError('');
                setWebhookModalOpen(true);
              }}
              aria-label="Adicionar novo webhook"
              className="px-2 py-1 rounded-md bg-pink-500/15 hover:bg-pink-500/25 border border-pink-500/35 text-pink-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Adicionar</span>
            </button>
          </div>

          {showWebhooksSection && (
            <div className="px-2 pb-2 space-y-1.5">
              {loadingResources && webhooks.length === 0 ? (
                <p className="text-[11px] text-slate-500 px-1 py-1">A carregar webhooks...</p>
              ) : filteredWebhooks.length === 0 ? (
                <p className="text-[11px] text-slate-500 px-1 py-1">Nenhum webhook configurado neste tenant.</p>
              ) : (
                filteredWebhooks.map((wh) => (
                  <div
                    key={wh.id}
                    draggable
                    onDragStart={(e) =>
                      handleDragStart(e, 'webhook_io', true, {
                        direction: wh.direcao,
                        webhookId: wh.id,
                        url: wh.url,
                        method: 'POST',
                      })
                    }
                    className="rounded-lg border border-slate-800 bg-slate-900/90 p-2 space-y-1.5 hover:border-pink-500/50"
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onAddNode(
                            'webhook_io',
                            {
                              direction: wh.direcao,
                              webhookId: wh.id,
                              url: wh.url,
                              method: 'POST',
                            },
                            `Webhook · ${wh.nome}`
                          )
                        }
                        className="text-left min-w-0 flex-1 cursor-pointer"
                        title="Clique para adicionar este webhook ao fluxo"
                      >
                        <p className="text-xs font-semibold text-white truncate">{wh.nome}</p>
                        <p className="text-[10px] text-slate-400 truncate font-mono">{wh.url}</p>
                      </button>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase ${
                          wh.direcao === 'entrada'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                        }`}
                      >
                        {wh.direcao}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span className="font-mono truncate">Segredo: {wh.secret_hint}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void onToggleWebhook(wh)}
                          aria-label={wh.ativo ? `Desactivar webhook ${wh.nome}` : `Activar webhook ${wh.nome}`}
                          title={wh.ativo ? 'Activo' : 'Inactivo'}
                          className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                            wh.ativo ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          <Power className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteWebhook(wh.id)}
                          aria-label={`Remover webhook ${wh.nome}`}
                          title="Eliminar webhook"
                          className="p-1 rounded text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Configured Tenant Plugins Section */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden">
          <div className="px-2.5 py-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowPluginsSection((v) => !v)}
              aria-expanded={showPluginsSection}
              className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
            >
              <Plug className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200 truncate">Plugins</span>
              <span className="text-[10px] font-mono text-slate-400">({filteredPlugins.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPlError('');
                setPluginModalOpen(true);
              }}
              aria-label="Adicionar novo plugin"
              className="px-2 py-1 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Adicionar</span>
            </button>
          </div>

          {showPluginsSection && (
            <div className="px-2 pb-2 space-y-1.5">
              {loadingResources && plugins.length === 0 ? (
                <p className="text-[11px] text-slate-500 px-1 py-1">A carregar plugins...</p>
              ) : filteredPlugins.length === 0 ? (
                <p className="text-[11px] text-slate-500 px-1 py-1">Nenhum plugin registado neste tenant.</p>
              ) : (
                filteredPlugins.map((pl) => {
                  const pluginNodeAllowed = tenantPlanTier !== 'basico';
                  return (
                    <div
                      key={pl.id}
                      draggable={pluginNodeAllowed}
                      onDragStart={(e) =>
                        handleDragStart(e, 'plugin_extension', pluginNodeAllowed, {
                          pluginId: pl.id,
                          action: pl.tipo,
                          payloadJson: '{}',
                        })
                      }
                      className="rounded-lg border border-slate-800 bg-slate-900/90 p-2 space-y-1.5 hover:border-indigo-500/50"
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          disabled={!pluginNodeAllowed}
                          onClick={() =>
                            onAddNode(
                              'plugin_extension',
                              { pluginId: pl.id, action: pl.tipo, payloadJson: '{}' },
                              `Plugin · ${pl.nome}`
                            )
                          }
                          title={
                            pluginNodeAllowed
                              ? 'Clique para inserir este plugin no canvas'
                              : 'Disponível no Plano Pro'
                          }
                          className={`text-left min-w-0 flex-1 ${
                            pluginNodeAllowed ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                          }`}
                        >
                          <p className="text-xs font-semibold text-white truncate">{pl.nome}</p>
                          <p className="text-[10px] text-slate-400 truncate">
                            {PLUGIN_TYPE_LABELS[pl.tipo]} · v{pl.versao}
                          </p>
                        </button>
                        {!pluginNodeAllowed && (
                          <span
                            title="Disponível no Plano Pro"
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9px] font-semibold"
                          >
                            <Lock className="w-2.5 h-2.5" />
                            <span>Plano Pro</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                        <span className="truncate font-mono">{pl.endpoint_url || 'Execução interna SGE'}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void onTogglePlugin(pl)}
                            aria-label={pl.ativo ? `Desactivar plugin ${pl.nome}` : `Activar plugin ${pl.nome}`}
                            className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                              pl.ativo ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeletePlugin(pl.id)}
                            aria-label={`Remover plugin ${pl.nome}`}
                            className="p-1 rounded text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Add Webhook Quick Modal */}
      {webhookModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setWebhookModalOpen(false);
          }}
          className="fixed inset-0 z-[150] bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-bold text-white">Adicionar Webhook do Tenant</h4>
              <button
                type="button"
                onClick={() => setWebhookModalOpen(false)}
                aria-label="Fechar janela de webhook"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createdSecretOnce ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1">
                  <p className="font-bold">Guarde o segredo HMAC-SHA256 agora</p>
                  <p className="text-[11px] leading-relaxed">
                    Por segurança, este segredo é apresentado apenas uma vez no momento da criação.
                  </p>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Endpoint</label>
                  <p className="px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono break-all text-slate-200">
                    {createdSecretOnce.url}
                  </p>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Segredo de Assinatura</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={createdSecretOnce.secret}
                      className="flex-1 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-emerald-300"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(createdSecretOnce.secret);
                        setCopiedSecret(true);
                        setTimeout(() => setCopiedSecret(false), 1800);
                      }}
                      className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedSecret ? 'Copiado' : 'Copiar'}</span>
                    </button>
                  </div>
                </div>
                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedSecretOnce(null);
                      setWebhookModalOpen(false);
                    }}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer"
                  >
                    Concluir
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleWebhookSubmit} className="space-y-3">
                {whError && (
                  <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                    {whError}
                  </p>
                )}
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Nome do Webhook *</label>
                  <input
                    type="text"
                    value={whName}
                    onChange={(e) => setWhName(e.target.value)}
                    placeholder="Ex.: Integração ERP Financeiro"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Direcção</label>
                  <select
                    value={whDirection}
                    onChange={(e) => setWhDirection(e.target.value as 'entrada' | 'saida')}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    <option value="entrada">Entrada (Receber eventos externos)</option>
                    <option value="saida">Saída (Enviar eventos via HTTPS)</option>
                  </select>
                </div>
                {whDirection === 'saida' && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">URL HTTPS de destino *</label>
                    <input
                      type="url"
                      value={whUrl}
                      onChange={(e) => setWhUrl(e.target.value)}
                      placeholder="https://api.instituicao.mz/webhooks/sge"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Descrição (opcional)</label>
                  <textarea
                    rows={2}
                    value={whDesc}
                    onChange={(e) => setWhDesc(e.target.value)}
                    placeholder="Finalidade deste webhook no tenant..."
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setWebhookModalOpen(false)}
                    className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={whSubmitting}
                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                  >
                    {whSubmitting ? 'A criar...' : 'Criar Webhook'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Add Plugin Quick Modal */}
      {pluginModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setPluginModalOpen(false);
          }}
          className="fixed inset-0 z-[150] bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-bold text-white">Adicionar Plugin / Extensão</h4>
              <button
                type="button"
                onClick={() => setPluginModalOpen(false)}
                aria-label="Fechar janela de plugin"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handlePluginSubmit} className="space-y-3">
              {plError && (
                <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                  {plError}
                </p>
              )}
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Nome do Plugin *</label>
                <input
                  type="text"
                  value={plName}
                  onChange={(e) => setPlName(e.target.value)}
                  placeholder="Ex.: Conector Pagamentos M-Pesa"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Tipo</label>
                  <select
                    value={plType}
                    onChange={(e) => setPlType(e.target.value as TenantPluginRecord['tipo'])}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    <option value="custom_api">API Personalizada</option>
                    <option value="webhook_connector">Conector Webhook</option>
                    <option value="google_sheets">Google Sheets</option>
                    <option value="whatsapp_gateway">Gateway WhatsApp/SMS</option>
                    <option value="crm_sync">Sincronização CRM</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Versão</label>
                  <input
                    type="text"
                    value={plVersion}
                    onChange={(e) => setPlVersion(e.target.value)}
                    placeholder="1.0.0"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Endpoint HTTPS (opcional)</label>
                <input
                  type="url"
                  value={plEndpoint}
                  onChange={(e) => setPlEndpoint(e.target.value)}
                  placeholder="https://extensao.instituicao.mz/executar"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Descrição (opcional)</label>
                <textarea
                  rows={2}
                  value={plDesc}
                  onChange={(e) => setPlDesc(e.target.value)}
                  placeholder="Descreva o papel desta extensão..."
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setPluginModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={plSubmitting}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                >
                  {plSubmitting ? 'A guardar...' : 'Registar Plugin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
