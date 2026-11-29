import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Braces,
  Check,
  Copy,
  CopyPlus,
  Expand,
  Move,
  Pin,
  Play,
  Power,
  Trash2,
  X,
} from 'lucide-react';
import { AI_MODEL_CATALOG, AI_PROVIDER_LABELS, AI_PROVIDER_ORDER } from '../../../shared/aiModels';
import {
  WORKFLOW_CATEGORY_MAP,
  WORKFLOW_JSON_VARIABLES,
  WORKFLOW_NODE_MAP,
} from '../../../shared/workflowCatalog';
import { WorkflowIcon } from './WorkflowIcon';
import type {
  N8nNodeExecutionTrace,
  N8nWorkflowNode,
  TenantPluginRecord,
  TenantWebhookRecord,
} from '../../../types';

interface WorkflowNodeInspectorProps {
  node: N8nWorkflowNode | null;
  nodeErrors: string[];
  nodeTrace?: N8nNodeExecutionTrace;
  latestContextJson?: Record<string, any>;
  mode: 'docked' | 'floating';
  onToggleMode: () => void;
  onClose: () => void;
  onUpdateNode: (nodeId: string, updater: (prev: N8nWorkflowNode) => N8nWorkflowNode) => void;
  onExecuteSingleNode: (nodeId: string) => void;
  runningNodeId: string | null;
  onDuplicateNode: (nodeId: string) => void;
  onToggleDisableNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  webhooks: TenantWebhookRecord[];
  plugins: TenantPluginRecord[];
}

interface AutoExpandTextareaProps {
  value: string;
  onChange: (nextVal: string) => void;
  placeholder?: string;
  minRows?: number;
  maxHeightPx?: number;
  mono?: boolean;
  allowVariables?: boolean;
  ariaLabel?: string;
}

const AutoExpandTextarea: React.FC<AutoExpandTextareaProps> = ({
  value,
  onChange,
  placeholder,
  minRows = 2,
  maxHeightPx = 220,
  mono = false,
  allowVariables = true,
  ariaLabel,
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [showVars, setShowVars] = useState(false);

  const resize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextH = Math.min(Math.max(el.scrollHeight, minRows * 22 + 12), maxHeightPx);
    el.style.height = `${nextH}px`;
  }, [minRows, maxHeightPx]);

  useEffect(() => {
    resize();
  }, [value, resize]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    onChange(next);
    if (allowVariables && next.endsWith('{{$')) {
      setShowVars(true);
    }
  };

  const insertExpr = (expr: string) => {
    const el = ref.current;
    if (!el) {
      onChange(value ? `${value} ${expr}` : expr);
      setShowVars(false);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const prefix = value.slice(0, start);
    const cleanedPrefix = prefix.endsWith('{{$json.')
      ? prefix.slice(0, -8)
      : prefix.endsWith('{{$')
      ? prefix.slice(0, -3)
      : prefix;
    const nextVal = `${cleanedPrefix}${expr}${value.slice(end)}`;
    onChange(nextVal);
    setShowVars(false);
    setTimeout(() => {
      el.focus();
      const pos = cleanedPrefix.length + expr.length;
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  return (
    <div className="space-y-1 relative">
      <textarea
        ref={ref}
        rows={minRows}
        wrap="soft"
        aria-label={ariaLabel}
        value={value}
        onChange={handleChange}
        placeholder={placeholder}
        className={`w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-none overflow-y-auto whitespace-pre-wrap break-words leading-relaxed ${
          mono ? 'font-mono' : ''
        }`}
      />
      {allowVariables && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowVars((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-[10px] font-mono text-indigo-300 cursor-pointer"
          >
            <Braces className="w-3 h-3" />
            <span>{showVars ? 'Fechar variáveis $json' : 'Inserir variável {{$json}}'}</span>
          </button>
        </div>
      )}
      {allowVariables && showVars && (
        <div className="rounded-lg border border-slate-700 bg-slate-950 p-1.5 max-h-40 overflow-y-auto space-y-1 shadow-xl z-20">
          {WORKFLOW_JSON_VARIABLES.map((v) => (
            <button
              key={v.expr}
              type="button"
              onClick={() => insertExpr(v.expr)}
              className="w-full px-2 py-1 rounded hover:bg-slate-800 text-left flex items-center justify-between gap-2 cursor-pointer"
            >
              <span className="text-[11px] font-mono text-indigo-300 truncate">{v.expr}</span>
              <span className="text-[10px] text-slate-400 truncate">{v.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const WorkflowNodeInspector: React.FC<WorkflowNodeInspectorProps> = ({
  node,
  nodeErrors,
  nodeTrace,
  latestContextJson,
  mode,
  onToggleMode,
  onClose,
  onUpdateNode,
  onExecuteSingleNode,
  runningNodeId,
  onDuplicateNode,
  onToggleDisableNode,
  onDeleteNode,
  webhooks,
  plugins,
}) => {
  const [activeTab, setActiveTab] = useState<'params' | 'settings' | 'json'>('params');
  const [copiedJson, setCopiedJson] = useState<'in' | 'out' | null>(null);
  const [expandedJsonModal, setExpandedJsonModal] = useState<{ title: string; content: string } | null>(null);

  // Floating position & size clamped inside viewport
  const [floatPos, setFloatPos] = useState<{ x: number; y: number }>(() => ({
    x: typeof window !== 'undefined' ? Math.max(24, window.innerWidth - 440) : 640,
    y: 88,
  }));
  const [floatSize, setFloatSize] = useState<{ width: number; height: number }>({
    width: 410,
    height: 560,
  });

  const dragRef = useRef<{
    type: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const state = dragRef.current;
      if (!state) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (state.type === 'move') {
        const dx = e.clientX - state.startX;
        const dy = e.clientY - state.startY;
        const clampedX = Math.min(Math.max(12, state.origX + dx), Math.max(12, vw - state.origW - 12));
        const clampedY = Math.min(Math.max(12, state.origY + dy), Math.max(12, vh - 140));
        setFloatPos({ x: clampedX, y: clampedY });
      } else {
        const dx = e.clientX - state.startX;
        const dy = e.clientY - state.startY;
        const nextW = Math.min(640, Math.max(320, state.origW + dx));
        const nextH = Math.min(Math.round(vh * 0.85), Math.max(360, state.origH + dy));
        setFloatSize({ width: nextW, height: nextH });
      }
    };
    const onPointerUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const catalogItem = node ? WORKFLOW_NODE_MAP[node.type] : undefined;
  const catMeta = WORKFLOW_CATEGORY_MAP[catalogItem?.category || 'utility'];

  const setParam = useCallback(
    (key: string, val: any) => {
      if (!node) return;
      onUpdateNode(node.id, (prev) => ({
        ...prev,
        parameters: { ...(prev.parameters || {}), [key]: val },
      }));
    },
    [node, onUpdateNode]
  );

  const inputJsonText = useMemo(() => {
    const payload = nodeTrace?.input ?? latestContextJson ?? { aviso: 'Execute o fluxo ou este nó para visualizar o JSON de entrada.' };
    return JSON.stringify(payload, null, 2);
  }, [nodeTrace, latestContextJson]);

  const outputJsonText = useMemo(() => {
    const payload = nodeTrace?.output ?? {
      aviso: 'Nenhuma saída capturada ainda. Utilize o botão "Executar este nó" ou execute o fluxo completo.',
    };
    return JSON.stringify(payload, null, 2);
  }, [nodeTrace]);

  if (!node) {
    return (
      <div
        role="region"
        aria-label="Propriedades do nó"
        className="flex flex-col h-full min-h-0 bg-slate-900 border-l border-slate-800 text-slate-200 p-5 justify-center items-center text-center space-y-2"
      >
        <p className="text-xs font-bold text-white">Nenhum nó seleccionado</p>
        <p className="text-[11px] text-slate-400 leading-relaxed max-w-[240px]">
          Clique num nó no canvas para editar parâmetros, definições de execução e dados JSON.
        </p>
      </div>
    );
  }

  const p = node.parameters || {};
  const isRunningThis = runningNodeId === node.id;

  const containerStyle: React.CSSProperties | undefined =
    mode === 'floating'
      ? {
          position: 'fixed',
          left: floatPos.x,
          top: floatPos.y,
          width: floatSize.width,
          height: floatSize.height,
          zIndex: 145,
        }
      : undefined;

  return (
    <div
      role="region"
      aria-label={`Propriedades do nó ${node.name}`}
      style={containerStyle}
      className={`flex flex-col min-h-0 bg-slate-900 text-slate-100 ${
        mode === 'floating'
          ? 'rounded-2xl border border-indigo-500/50 shadow-2xl overflow-hidden'
          : 'h-full border-l border-slate-800 overflow-hidden'
      }`}
    >
      {/* Header (draggable when floating) */}
      <div
        onPointerDown={(e) => {
          if (mode !== 'floating') return;
          if ((e.target as HTMLElement).closest('button, input')) return;
          dragRef.current = {
            type: 'move',
            startX: e.clientX,
            startY: e.clientY,
            origX: floatPos.x,
            origY: floatPos.y,
            origW: floatSize.width,
            origH: floatSize.height,
          };
        }}
        className={`shrink-0 px-3 py-2.5 border-b border-slate-800 bg-slate-950/80 space-y-2 ${
          mode === 'floating' ? 'cursor-move select-none' : ''
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${catMeta.iconBgClass}`}>
              <WorkflowIcon iconKey={catalogItem?.iconKey} className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <input
                type="text"
                aria-label="Nome do nó"
                value={node.name}
                onChange={(e) =>
                  onUpdateNode(node.id, (prev) => ({
                    ...prev,
                    name: e.target.value,
                  }))
                }
                className="w-full bg-transparent text-xs font-bold text-white border border-transparent hover:border-slate-700 focus:border-indigo-500 focus:bg-slate-950 rounded px-1.5 py-0.5 focus:outline-none"
              />
              <p className="text-[10px] text-slate-400 px-1.5 truncate">
                {catalogItem?.label || node.type} · <span className="font-mono">{node.id}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleMode}
              aria-label={mode === 'floating' ? 'Acoplar inspector na lateral' : 'Desacoplar inspector como janela flutuante'}
              title={mode === 'floating' ? 'Acoplar painel' : 'Desacoplar (janela flutuante)'}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
            >
              {mode === 'floating' ? <Pin className="w-3.5 h-3.5" /> : <Move className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar inspector de propriedades"
              title="Fechar painel"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Action Strip */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isRunningThis || node.disabled}
            onClick={() => onExecuteSingleNode(node.id)}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Play className="w-3 h-3" />
            <span>{isRunningThis ? 'A executar...' : 'Executar este nó'}</span>
          </button>
          <button
            type="button"
            onClick={() => onDuplicateNode(node.id)}
            title="Duplicar nó"
            aria-label="Duplicar nó"
            className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            <CopyPlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onToggleDisableNode(node.id)}
            title={node.disabled ? 'Activar nó' : 'Desactivar nó'}
            aria-label={node.disabled ? 'Activar nó' : 'Desactivar nó'}
            className={`p-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 cursor-pointer ${
              node.disabled ? 'text-amber-400 border-amber-500/40' : 'text-slate-300'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteNode(node.id)}
            title="Eliminar nó"
            aria-label="Eliminar nó"
            className="p-1.5 rounded-lg border border-rose-500/35 text-rose-400 hover:bg-rose-500/15 cursor-pointer ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Validation Error Banner inside Inspector */}
      {nodeErrors.length > 0 && (
        <div className="shrink-0 px-3 py-2 bg-rose-950/60 border-b border-rose-500/35 text-[11px] text-rose-200 space-y-1">
          {nodeErrors.map((err, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
          ))}
        </div>
      )}

      {/* Full-width Non-Truncated Tabs */}
      <div className="shrink-0 flex w-full border-b border-slate-800 bg-slate-950/60">
        {(
          [
            { id: 'params', label: 'Parâmetros' },
            { id: 'settings', label: 'Definições' },
            { id: 'json', label: 'Dados JSON' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 whitespace-nowrap px-2 py-2.5 text-xs font-semibold text-center border-b-2 transition-colors cursor-pointer ${
              activeTab === tab.id
                ? 'border-indigo-400 text-indigo-300 bg-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3.5">
        {activeTab === 'params' && (
          <div className="space-y-3">
            {/* TRIGGERS */}
            {node.type === 'ticket_trigger' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Evento Disparador</label>
                  <select
                    value={String(p.event || 'ticket_created_or_replied')}
                    onChange={(e) => setParam('event', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="ticket_created_or_replied">Novo Ticket ou Nova Mensagem</option>
                    <option value="ticket_created">Apenas Novo Ticket</option>
                    <option value="ticket_replied">Apenas Resposta do Utilizador</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Canal</label>
                  <select
                    value={String(p.channel || 'portal')}
                    onChange={(e) => setParam('channel', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="portal">Portal das Escolas</option>
                    <option value="superadmin">Superadmin</option>
                    <option value="ia">Canal IA Directo</option>
                  </select>
                </div>
              </>
            )}

            {node.type === 'webhook_trigger' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Método HTTP</label>
                  <select
                    value={String(p.httpMethod || 'POST')}
                    onChange={(e) => setParam('httpMethod', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Caminho Relativo</label>
                  <input
                    type="text"
                    value={String(p.path || '/sge-support-hook')}
                    onChange={(e) => setParam('path', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                  />
                </div>
              </>
            )}

            {node.type === 'schedule_trigger' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Intervalo (minutos)</label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={Number(p.intervalMinutes ?? 15)}
                    onChange={(e) => setParam('intervalMinutes', Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Expressão Cron</label>
                  <input
                    type="text"
                    value={String(p.cronExpression || '*/15 * * * *')}
                    onChange={(e) => setParam('cronExpression', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                  />
                </div>
              </>
            )}

            {node.type === 'form_trigger' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Identificador do Formulário</label>
                  <input
                    type="text"
                    value={String(p.formId || 'suporte-geral')}
                    onChange={(e) => setParam('formId', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Campos Esperados</label>
                  <AutoExpandTextarea
                    value={String(p.fields || 'assunto,mensagem,categoria')}
                    onChange={(v) => setParam('fields', v)}
                    allowVariables={false}
                    mono
                  />
                </div>
              </>
            )}

            {node.type === 'email_trigger' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Caixa de Entrada Monitorizada</label>
                  <input
                    type="email"
                    value={String(p.mailbox || 'suporte@instituicao.mz')}
                    onChange={(e) => setParam('mailbox', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Filtro de Assunto (opcional)</label>
                  <input
                    type="text"
                    value={String(p.subjectFilter || '')}
                    onChange={(e) => setParam('subjectFilter', e.target.value)}
                    placeholder="Ex.: Propina, Urgente"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
              </>
            )}

            {node.type === 'manual_trigger' && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Rótulo de Execução Manual</label>
                <input
                  type="text"
                  value={String(p.label || 'Execução manual')}
                  onChange={(e) => setParam('label', e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                />
              </div>
            )}

            {/* CONHECIMENTO */}
            {(node.type === 'faq_search' || node.type === 'kb_search' || node.type === 'vector_search') && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Expressão de Pesquisa</label>
                  <AutoExpandTextarea
                    value={String(p.query || '{{$json.assunto}} {{$json.mensagem}}')}
                    onChange={(v) => setParam('query', v)}
                    placeholder="{{$json.assunto}} {{$json.mensagem}}"
                    mono
                    ariaLabel="Expressão de pesquisa"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Limite de Artigos</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={Number(node.type === 'vector_search' ? p.topK ?? 4 : p.limit ?? 5)}
                      onChange={(e) => setParam(node.type === 'vector_search' ? 'topK' : 'limit', Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    />
                  </div>
                  {node.type === 'vector_search' && (
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Score Mínimo</label>
                      <input
                        type="number"
                        step="0.05"
                        min={0.1}
                        max={1}
                        value={Number(p.minScore ?? 0.35)}
                        onChange={(e) => setParam('minScore', Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                      />
                    </div>
                  )}
                </div>
              </>
            )}

            {/* LÓGICA */}
            {(node.type === 'if_condition' || node.type === 'filter_items') && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Expressão Esquerda</label>
                  <AutoExpandTextarea
                    value={String(p.leftValue || '{{$json.faq_count}}')}
                    onChange={(v) => setParam('leftValue', v)}
                    mono
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Operador</label>
                  <select
                    value={String(p.operator || 'gt')}
                    onChange={(e) => setParam('operator', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="equals">Igual a (equals)</option>
                    <option value="not_equals">Diferente de</option>
                    <option value="contains">Contém texto</option>
                    <option value="not_contains">Não contém</option>
                    <option value="gt">Maior que (&gt;)</option>
                    <option value="gte">Maior ou igual (&gt;=)</option>
                    <option value="lt">Menor que (&lt;)</option>
                    <option value="lte">Menor ou igual (&lt;=)</option>
                    <option value="is_empty">Está vazio</option>
                    <option value="is_not_empty">Não está vazio</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Valor Direita</label>
                  <AutoExpandTextarea
                    value={String(p.rightValue ?? '')}
                    onChange={(v) => setParam('rightValue', v)}
                    mono
                  />
                </div>
              </>
            )}

            {node.type === 'switch_router' && (
              <div className="space-y-2.5">
                <p className="text-[11px] text-slate-400">
                  Regras avaliadas em ordem para encaminhar para Caso 1, Caso 2 ou Restante.
                </p>
                {([0, 1] as const).map((idx) => {
                  const rules = Array.isArray(p.rules) ? p.rules : [];
                  const rule = rules[idx] || { leftValue: '{{$json.classificacao}}', operator: 'equals', rightValue: '' };
                  const updateRule = (patch: Record<string, any>) => {
                    const nextRules = [
                      rules[0] || { leftValue: '{{$json.classificacao}}', operator: 'equals', rightValue: 'financeiro' },
                      rules[1] || { leftValue: '{{$json.classificacao}}', operator: 'equals', rightValue: 'academico' },
                    ];
                    nextRules[idx] = { ...rule, ...patch };
                    setParam('rules', nextRules);
                  };
                  return (
                    <div key={idx} className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
                      <p className="text-[11px] font-bold text-violet-300">Caso {idx + 1}</p>
                      <input
                        type="text"
                        value={String(rule.leftValue || '')}
                        onChange={(e) => updateRule({ leftValue: e.target.value })}
                        placeholder="{{$json.classificacao}}"
                        className="w-full px-2 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs font-mono text-white"
                      />
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          value={String(rule.operator || 'equals')}
                          onChange={(e) => updateRule({ operator: e.target.value })}
                          className="px-2 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs text-white"
                        >
                          <option value="equals">Igual</option>
                          <option value="contains">Contém</option>
                          <option value="gt">Maior que</option>
                        </select>
                        <input
                          type="text"
                          value={String(rule.rightValue || '')}
                          onChange={(e) => updateRule({ rightValue: e.target.value })}
                          placeholder="Valor"
                          className="px-2 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs text-white"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {node.type === 'merge_nodes' && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Modo de Junção</label>
                <select
                  value={String(p.mode || 'append')}
                  onChange={(e) => setParam('mode', e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                >
                  <option value="append">Anexar e preservar variáveis acumuladas</option>
                  <option value="combine">Combinar último ramo vencedor</option>
                </select>
              </div>
            )}

            {node.type === 'wait_delay' && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Atraso em milissegundos (máx. 5000ms)</label>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  value={Number(p.delayMs ?? 250)}
                  onChange={(e) => setParam('delayMs', Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                />
              </div>
            )}

            {node.type === 'loop_items' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Lista de Itens ($json)</label>
                  <AutoExpandTextarea
                    value={String(p.itemsField || '{{$json.artigos_faq}}')}
                    onChange={(v) => setParam('itemsField', v)}
                    mono
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Tamanho do Lote</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={Number(p.batchSize ?? 1)}
                      onChange={(e) => setParam('batchSize', Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Máx. Iterações</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={Number(p.maxIterations ?? 10)}
                      onChange={(e) => setParam('maxIterations', Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    />
                  </div>
                </div>
              </>
            )}

            {/* IA */}
            {(node.type === 'ai_agent' || node.type === 'gemini_llm') && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Modelo de Linguagem</label>
                  <select
                    value={String(p.modelo || '')}
                    onChange={(e) => setParam('modelo', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="">Usar modelo padrão do agente</option>
                    {AI_PROVIDER_ORDER.map((prov) => (
                      <optgroup key={prov} label={AI_PROVIDER_LABELS[prov]}>
                        {AI_MODEL_CATALOG.filter((m) => m.provider === prov).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Prompt de Sistema (opcional)</label>
                  <AutoExpandTextarea
                    value={String(p.prompt_sistema || '')}
                    onChange={(v) => setParam('prompt_sistema', v)}
                    minRows={3}
                    placeholder="Instruções adicionais de comportamento para este nó..."
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Mensagem de Entrada</label>
                  <AutoExpandTextarea
                    value={String(p.mensagem_usuario || '{{$json.mensagem}}')}
                    onChange={(v) => setParam('mensagem_usuario', v)}
                    mono
                  />
                </div>
              </>
            )}

            {node.type === 'conversation_memory' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Janela de Turnos</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={Number(p.windowSize ?? 8)}
                    onChange={(e) => setParam('windowSize', Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Chave de Sessão</label>
                  <AutoExpandTextarea
                    value={String(p.sessionKey || '{{$json.ticket_id}}')}
                    onChange={(v) => setParam('sessionKey', v)}
                    mono
                  />
                </div>
              </>
            )}

            {node.type === 'text_classifier' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Campo de Texto</label>
                  <AutoExpandTextarea
                    value={String(p.inputField || '{{$json.mensagem}}')}
                    onChange={(v) => setParam('inputField', v)}
                    mono
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Categorias e Palavras-chave (JSON)</label>
                  <AutoExpandTextarea
                    value={JSON.stringify(p.categories || [], null, 2)}
                    onChange={(v) => {
                      try {
                        setParam('categories', JSON.parse(v));
                      } catch {}
                    }}
                    minRows={4}
                    mono
                    allowVariables={false}
                  />
                </div>
              </>
            )}

            {node.type === 'info_extractor' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Texto de Origem</label>
                  <AutoExpandTextarea
                    value={String(p.inputField || '{{$json.mensagem}}')}
                    onChange={(v) => setParam('inputField', v)}
                    mono
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Entidades a Extrair (vírgulas)</label>
                  <AutoExpandTextarea
                    value={String(p.fields || 'codigo_estudante, telefone, curso, trimestre')}
                    onChange={(v) => setParam('fields', v)}
                    allowVariables={false}
                  />
                </div>
              </>
            )}

            {node.type === 'summarizer' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Texto / Histórico a Resumir</label>
                  <AutoExpandTextarea
                    value={String(p.inputField || '{{$json.conversa}}')}
                    onChange={(v) => setParam('inputField', v)}
                    mono
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Máximo de Frases</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={Number(p.maxSentences ?? 3)}
                    onChange={(e) => setParam('maxSentences', Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
              </>
            )}

            {/* ACÇÕES */}
            {node.type === 'respond_user' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Modelo de Resposta</label>
                  <AutoExpandTextarea
                    value={String(p.responseTemplate || '{{$json.resposta}}')}
                    onChange={(v) => setParam('responseTemplate', v)}
                    minRows={3}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Substituir Confiança (0-1, opcional)</label>
                  <input
                    type="text"
                    value={String(p.confidenceOverride ?? '')}
                    onChange={(e) => setParam('confidenceOverride', e.target.value)}
                    placeholder="Ex.: 0.90"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
              </>
            )}

            {node.type === 'escalate_human' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Motivo Interno do Escalonamento</label>
                  <AutoExpandTextarea
                    value={String(p.motivo || '')}
                    onChange={(v) => setParam('motivo', v)}
                    minRows={2}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Mensagem ao Utilizador</label>
                  <AutoExpandTextarea
                    value={String(p.mensagem_cliente || '')}
                    onChange={(v) => setParam('mensagem_cliente', v)}
                    minRows={3}
                  />
                </div>
              </>
            )}

            {node.type === 'create_ticket' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Assunto do Ticket</label>
                  <AutoExpandTextarea
                    value={String(p.assunto || '{{$json.assunto}}')}
                    onChange={(v) => setParam('assunto', v)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Prioridade</label>
                    <select
                      value={String(p.prioridade || 'normal')}
                      onChange={(e) => setParam('prioridade', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="baixa">Baixa</option>
                      <option value="normal">Normal</option>
                      <option value="alta">Alta</option>
                      <option value="urgente">Urgente</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Categoria</label>
                    <input
                      type="text"
                      value={String(p.categoria || 'Geral')}
                      onChange={(e) => setParam('categoria', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    />
                  </div>
                </div>
              </>
            )}

            {node.type === 'update_ticket' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Nova Prioridade</label>
                  <select
                    value={String(p.prioridade || 'alta')}
                    onChange={(e) => setParam('prioridade', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="baixa">Baixa</option>
                    <option value="normal">Normal</option>
                    <option value="alta">Alta</option>
                    <option value="urgente">Urgente</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Nota Interna</label>
                  <AutoExpandTextarea
                    value={String(p.nota_interna || '')}
                    onChange={(v) => setParam('nota_interna', v)}
                  />
                </div>
              </>
            )}

            {node.type === 'send_notification' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Perfil Destinatário</label>
                  <input
                    type="text"
                    value={String(p.targetRole || 'super_admin')}
                    onChange={(e) => setParam('targetRole', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Título</label>
                  <input
                    type="text"
                    value={String(p.title || 'Alerta de Automação')}
                    onChange={(e) => setParam('title', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Mensagem</label>
                  <AutoExpandTextarea value={String(p.message || '{{$json.assunto}}')} onChange={(v) => setParam('message', v)} />
                </div>
              </>
            )}

            {node.type === 'send_email' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Destinatário (To) *</label>
                  <input
                    type="text"
                    value={String(p.to || '')}
                    onChange={(e) => setParam('to', e.target.value)}
                    placeholder="coordenacao@escola.mz"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Assunto</label>
                  <AutoExpandTextarea value={String(p.subject || '{{$json.assunto}}')} onChange={(v) => setParam('subject', v)} />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Corpo do E-mail</label>
                  <AutoExpandTextarea value={String(p.body || '{{$json.resposta}}')} onChange={(v) => setParam('body', v)} minRows={3} />
                </div>
              </>
            )}

            {node.type === 'send_whatsapp_sms' && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Canal</label>
                    <select
                      value={String(p.channel || 'whatsapp')}
                      onChange={(e) => setParam('channel', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="sms">SMS</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Contacto Destino</label>
                    <input
                      type="text"
                      value={String(p.to || '{{$json.telefone}}')}
                      onChange={(e) => setParam('to', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Conteúdo da Mensagem</label>
                  <AutoExpandTextarea value={String(p.message || '{{$json.resposta}}')} onChange={(v) => setParam('message', v)} minRows={3} />
                </div>
              </>
            )}

            {/* INTEGRAÇÕES */}
            {node.type === 'webhook_io' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Webhook Registado no Tenant</label>
                  <select
                    value={String(p.webhookId || '')}
                    onChange={(e) => {
                      const found = webhooks.find((w) => w.id === e.target.value);
                      onUpdateNode(node.id, (prev) => ({
                        ...prev,
                        parameters: {
                          ...(prev.parameters || {}),
                          webhookId: e.target.value,
                          direction: found?.direcao || prev.parameters?.direction || 'saida',
                          url: found?.url || prev.parameters?.url || '',
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="">Personalizado / Manual</option>
                    {webhooks.map((wh) => (
                      <option key={wh.id} value={wh.id}>
                        {wh.nome} ({wh.direcao})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Direcção</label>
                    <select
                      value={String(p.direction || 'saida')}
                      onChange={(e) => setParam('direction', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="entrada">Entrada</option>
                      <option value="saida">Saída (HTTPS)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Método</label>
                    <select
                      value={String(p.method || 'POST')}
                      onChange={(e) => setParam('method', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                    </select>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Endereço / Endpoint</label>
                  <AutoExpandTextarea
                    value={String(p.url || '')}
                    onChange={(v) => setParam('url', v)}
                    placeholder="https://api.instituicao.mz/webhook"
                    mono
                    allowVariables={false}
                  />
                </div>
              </>
            )}

            {(node.type === 'http_request' || node.type === 'external_n8n') && (
              <>
                {node.type === 'http_request' && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Método HTTP</label>
                    <select
                      value={String(p.method || 'POST')}
                      onChange={(e) => setParam('method', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                      <option value="DELETE">DELETE</option>
                    </select>
                  </div>
                )}
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">URL HTTPS *</label>
                  <AutoExpandTextarea
                    value={String(p.url || '')}
                    onChange={(v) => setParam('url', v)}
                    placeholder="https://api.instituicao.mz/..."
                    mono
                    allowVariables={false}
                  />
                </div>
                {node.type === 'http_request' ? (
                  <>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Cabeçalhos (JSON)</label>
                      <AutoExpandTextarea
                        value={String(p.headersJson || '{}')}
                        onChange={(v) => setParam('headersJson', v)}
                        mono
                        allowVariables={false}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Corpo (JSON)</label>
                      <AutoExpandTextarea
                        value={String(p.bodyJson || '')}
                        onChange={(v) => setParam('bodyJson', v)}
                        minRows={3}
                        mono
                      />
                    </div>
                  </>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">ID Workflow Remoto (opcional)</label>
                    <input
                      type="text"
                      value={String(p.workflowId || '')}
                      onChange={(e) => setParam('workflowId', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                    />
                  </div>
                )}
              </>
            )}

            {node.type === 'plugin_extension' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Plugin do Tenant</label>
                  <select
                    value={String(p.pluginId || '')}
                    onChange={(e) => setParam('pluginId', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                  >
                    <option value="">Seleccione um plugin...</option>
                    {plugins.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.nome} ({pl.tipo})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Acção</label>
                  <input
                    type="text"
                    value={String(p.action || 'sync')}
                    onChange={(e) => setParam('action', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Payload Adicional (JSON)</label>
                  <AutoExpandTextarea value={String(p.payloadJson || '{}')} onChange={(v) => setParam('payloadJson', v)} mono />
                </div>
              </>
            )}

            {node.type === 'google_sheets' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">ID da Folha (Spreadsheet ID)</label>
                  <input
                    type="text"
                    value={String(p.spreadsheetId || '')}
                    onChange={(e) => setParam('spreadsheetId', e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Separador (Sheet)</label>
                    <input
                      type="text"
                      value={String(p.sheetName || 'Atendimentos')}
                      onChange={(e) => setParam('sheetName', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Operação</label>
                    <select
                      value={String(p.operation || 'append')}
                      onChange={(e) => setParam('operation', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                    >
                      <option value="append">Adicionar linha</option>
                      <option value="read">Consultar linhas</option>
                      <option value="update">Actualizar linha</option>
                    </select>
                  </div>
                </div>
              </>
            )}

            {/* UTILITÁRIOS */}
            {node.type === 'code_js' && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Código JavaScript Isolado (Sandbox)</label>
                <AutoExpandTextarea
                  value={String(p.jsCode || 'return { ...$json, processado_js: true };')}
                  onChange={(v) => setParam('jsCode', v)}
                  minRows={6}
                  maxHeightPx={320}
                  mono
                  allowVariables={false}
                />
                <p className="text-[10px] text-slate-400">
                  Variáveis disponíveis: <code className="text-indigo-300">$json</code>, <code className="text-indigo-300">items</code>. Retorne um objecto JSON.
                </p>
              </div>
            )}

            {node.type === 'edit_fields' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-300">Atribuições de Campos ($json)</label>
                  <button
                    type="button"
                    onClick={() => {
                      const list = Array.isArray(p.assignments) ? [...p.assignments] : [];
                      list.push({ name: 'nova_variavel', value: '' });
                      setParam('assignments', list);
                    }}
                    className="px-2 py-0.5 rounded bg-indigo-500/20 border border-indigo-500/40 text-indigo-200 text-[10px] font-semibold cursor-pointer"
                  >
                    + Campo
                  </button>
                </div>
                {(Array.isArray(p.assignments) ? p.assignments : []).map((row: any, idx: number) => (
                  <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 items-center">
                    <input
                      type="text"
                      value={String(row.name || '')}
                      onChange={(e) => {
                        const list = [...(p.assignments || [])];
                        list[idx] = { ...row, name: e.target.value };
                        setParam('assignments', list);
                      }}
                      placeholder="campo"
                      className="px-2 py-1.5 rounded border border-slate-700 bg-slate-950 text-xs font-mono text-white"
                    />
                    <input
                      type="text"
                      value={String(row.value || '')}
                      onChange={(e) => {
                        const list = [...(p.assignments || [])];
                        list[idx] = { ...row, value: e.target.value };
                        setParam('assignments', list);
                      }}
                      placeholder="valor ou {{$json.*}}"
                      className="px-2 py-1.5 rounded border border-slate-700 bg-slate-950 text-xs font-mono text-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const list = (p.assignments || []).filter((_: any, i: number) => i !== idx);
                        setParam('assignments', list);
                      }}
                      aria-label="Remover variável"
                      className="p-1.5 rounded text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {node.type === 'format_date' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Data de Entrada</label>
                  <AutoExpandTextarea
                    value={String(p.inputDate || '{{$json.triggered_at}}')}
                    onChange={(v) => setParam('inputDate', v)}
                    mono
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Campo de Saída</label>
                    <input
                      type="text"
                      value={String(p.outputField || 'data_formatada')}
                      onChange={(e) => setParam('outputField', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-300">Fuso Horário</label>
                    <input
                      type="text"
                      value={String(p.timezone || 'Africa/Maputo')}
                      onChange={(e) => setParam('timezone', e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
                    />
                  </div>
                </div>
              </>
            )}

            {node.type === 'sticky_note' && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Texto da Nota / Comentário</label>
                <AutoExpandTextarea
                  value={String(p.text || '')}
                  onChange={(v) => setParam('text', v)}
                  minRows={5}
                  allowVariables={false}
                />
              </div>
            )}
          </div>
        )}

        {activeTab === 'settings' && (
          <div className="space-y-3.5">
            <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Repetir ao Falhar (Retry)</p>
                <p className="text-[10px] text-slate-400">Tenta novamente automaticamente se ocorrer falha transitória.</p>
              </div>
              <input
                type="checkbox"
                checked={Boolean(node.retryOnFail)}
                onChange={(e) =>
                  onUpdateNode(node.id, (prev) => ({
                    ...prev,
                    retryOnFail: e.target.checked,
                  }))
                }
                className="w-4 h-4 accent-indigo-500"
              />
            </label>

            {node.retryOnFail && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Máximo de Tentativas (1 - 5)</label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={Number(node.maxTries ?? 2)}
                  onChange={(e) =>
                    onUpdateNode(node.id, (prev) => ({
                      ...prev,
                      maxTries: Math.min(5, Math.max(1, Number(e.target.value) || 1)),
                    }))
                  }
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-300">Timeout de Execução (ms)</label>
              <input
                type="number"
                min={100}
                max={60000}
                step={100}
                value={Number(node.timeoutMs ?? 15000)}
                onChange={(e) =>
                  onUpdateNode(node.id, (prev) => ({
                    ...prev,
                    timeoutMs: Math.min(60000, Math.max(100, Number(e.target.value) || 15000)),
                  }))
                }
                className="w-full px-2.5 py-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white font-mono"
              />
            </div>

            <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Continuar se Falhar</p>
                <p className="text-[10px] text-slate-400">Permite que os nós seguintes executem mesmo após erro.</p>
              </div>
              <input
                type="checkbox"
                checked={Boolean(node.continueOnFail)}
                onChange={(e) =>
                  onUpdateNode(node.id, (prev) => ({
                    ...prev,
                    continueOnFail: e.target.checked,
                  }))
                }
                className="w-4 h-4 accent-indigo-500"
              />
            </label>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-300">Observações Técnicas</label>
              <AutoExpandTextarea
                value={String(node.notes || '')}
                onChange={(v) =>
                  onUpdateNode(node.id, (prev) => ({
                    ...prev,
                    notes: v,
                  }))
                }
                minRows={3}
                allowVariables={false}
                placeholder="Notas operacionais internas sobre este nó..."
              />
            </div>
          </div>
        )}

        {activeTab === 'json' && (
          <div className="space-y-3">
            {/* Input JSON */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 overflow-hidden">
              <div className="px-2.5 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-200">JSON de Entrada</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(inputJsonText);
                      setCopiedJson('in');
                      setTimeout(() => setCopiedJson(null), 1500);
                    }}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedJson === 'in' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedJson === 'in' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedJsonModal({ title: `Entrada · ${node.name}`, content: inputJsonText })}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Expand className="w-3 h-3" />
                    <span>Expandir</span>
                  </button>
                </div>
              </div>
              <pre className="p-2.5 text-[11px] font-mono text-sky-200 max-h-48 overflow-auto whitespace-pre-wrap break-words">
                {inputJsonText}
              </pre>
            </div>

            {/* Output JSON */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 overflow-hidden">
              <div className="px-2.5 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-200">JSON de Saída</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(outputJsonText);
                      setCopiedJson('out');
                      setTimeout(() => setCopiedJson(null), 1500);
                    }}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedJson === 'out' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedJson === 'out' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedJsonModal({ title: `Saída · ${node.name}`, content: outputJsonText })}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Expand className="w-3 h-3" />
                    <span>Expandir</span>
                  </button>
                </div>
              </div>
              <pre className="p-2.5 text-[11px] font-mono text-emerald-200 max-h-56 overflow-auto whitespace-pre-wrap break-words">
                {outputJsonText}
              </pre>
            </div>
          </div>
        )}
      </div>

      {/* Bottom-right resize handle in Floating Mode */}
      {mode === 'floating' && (
        <div
          onPointerDown={(e) => {
            e.stopPropagation();
            dragRef.current = {
              type: 'resize',
              startX: e.clientX,
              startY: e.clientY,
              origX: floatPos.x,
              origY: floatPos.y,
              origW: floatSize.width,
              origH: floatSize.height,
            };
          }}
          title="Arrastar para redimensionar janela"
          className="shrink-0 h-3 bg-slate-950 border-t border-slate-800 flex items-center justify-end px-2 cursor-nwse-resize"
        >
          <span className="w-3 h-1 rounded-full bg-slate-600" />
        </div>
      )}

      {/* Expanded JSON Modal */}
      {expandedJsonModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpandedJsonModal(null);
          }}
          className="fixed inset-0 z-[160] bg-slate-950/80 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-3xl max-h-[82vh] rounded-2xl border border-slate-700 bg-slate-900 flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-white truncate">{expandedJsonModal.title}</h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(expandedJsonModal.content)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedJsonModal(null)}
                  aria-label="Fechar visor JSON"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <pre className="flex-1 min-h-0 overflow-auto p-4 text-xs font-mono text-slate-100 bg-slate-950 whitespace-pre-wrap break-words">
              {expandedJsonModal.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
