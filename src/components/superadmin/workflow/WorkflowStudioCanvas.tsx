import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  MiniMap,
  Handle,
  Position,
  ConnectionLineType,
  MarkerType,
  useReactFlow,
  type Node,
  type Edge,
  type Connection,
  type NodeProps,
  type NodeChangeset,
  type EdgeChangeset,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Grid3X3,
  LayoutGrid,
  Maximize2,
  Play,
  Power,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  WORKFLOW_CATEGORY_MAP,
  WORKFLOW_NODE_MAP,
  type WorkflowNodeCatalogItem,
} from '../../../shared/workflowCatalog';
import { isWorkflowTriggerNodeType } from '../../../shared/workflowValidation';
import { WorkflowIcon } from './WorkflowIcon';
import type {
  N8nNodeExecutionTrace,
  N8nWorkflowConnection,
  N8nWorkflowNode,
  N8nWorkflowNodeType,
} from '../../../types';

interface WorkflowNodeCardData extends Record<string, unknown> {
  wfNode: N8nWorkflowNode;
  catalog?: WorkflowNodeCatalogItem;
  errors: string[];
  trace?: N8nNodeExecutionTrace;
  isSelected: boolean;
  onQuickRun: (nodeId: string) => void;
  onQuickDuplicate: (nodeId: string) => void;
  onQuickToggleDisable: (nodeId: string) => void;
  onQuickDelete: (nodeId: string) => void;
}

const OUTPUT_PORT_LABELS: Record<string, string> = {
  main: 'Saída',
  true: 'Verdadeiro',
  false: 'Falso',
  case_0: 'Caso 1',
  case_1: 'Caso 2',
  fallback: 'Restante',
  item: 'Item',
  done: 'Concluído',
};

const WorkflowNodeCard: React.FC<NodeProps<Node<WorkflowNodeCardData>>> = ({ data }) => {
  const { wfNode, catalog, errors, trace, isSelected, onQuickRun, onQuickDuplicate, onQuickToggleDisable, onQuickDelete } =
    data;
  const catMeta = WORKFLOW_CATEGORY_MAP[catalog?.category || 'utility'];
  const outputs = catalog?.outputs || ['main'];
  const isTrigger = isWorkflowTriggerNodeType(wfNode.type);
  const isSticky = wfNode.type === 'sticky_note';
  const hasError = errors.length > 0;

  if (isSticky) {
    return (
      <div
        className={`w-[240px] rounded-xl border p-3 shadow-lg transition-all ${
          isSelected
            ? 'border-amber-400 ring-2 ring-amber-400/50 bg-amber-950/90'
            : 'border-amber-500/40 bg-amber-950/75 hover:border-amber-400/70'
        } text-amber-100`}
      >
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-amber-500/25">
          <div className="flex items-center gap-1.5 min-w-0">
            <WorkflowIcon iconKey="sticky_note" className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="text-xs font-bold truncate">{wfNode.name}</span>
          </div>
          <button
            type="button"
            aria-label={`Remover nota ${wfNode.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onQuickDelete(wfNode.id);
            }}
            className="p-1 rounded hover:bg-amber-900/70 text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
        <p className="text-[11px] leading-relaxed text-amber-100/90 whitespace-pre-wrap mt-2 line-clamp-5">
          {String(wfNode.parameters?.text || 'Nota de documentação do fluxo.')}
        </p>
      </div>
    );
  }

  return (
    <div
      className={`group relative w-[252px] rounded-xl border bg-slate-900 text-slate-100 shadow-xl transition-all select-none ${
        wfNode.disabled ? 'opacity-55 border-dashed' : ''
      } ${
        isSelected
          ? 'border-indigo-400 ring-2 ring-indigo-500/40'
          : hasError
          ? 'border-rose-500/80 ring-1 ring-rose-500/30'
          : 'border-slate-700/90 hover:border-slate-500'
      }`}
    >
      {/* Category Left Accent Stripe */}
      <div
        className="absolute left-0 top-0 bottom-0 w-1 rounded-l-xl"
        style={{ backgroundColor: catMeta.accentHex }}
      />

      {/* Quick Action Bar on Hover or Selection */}
      <div
        className={`absolute -top-8 right-1 flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950/95 px-1.5 py-1 shadow-lg transition-opacity ${
          isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
      >
        <button
          type="button"
          aria-label={`Executar nó ${wfNode.name}`}
          title="Executar este nó"
          onClick={(e) => {
            e.stopPropagation();
            onQuickRun(wfNode.id);
          }}
          className="p-1 rounded text-emerald-400 hover:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 cursor-pointer"
        >
          <Play className="w-3 h-3" />
        </button>
        <button
          type="button"
          aria-label={`Duplicar nó ${wfNode.name}`}
          title="Duplicar nó"
          onClick={(e) => {
            e.stopPropagation();
            onQuickDuplicate(wfNode.id);
          }}
          className="p-1 rounded text-slate-300 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <Copy className="w-3 h-3" />
        </button>
        <button
          type="button"
          aria-label={wfNode.disabled ? `Activar nó ${wfNode.name}` : `Desactivar nó ${wfNode.name}`}
          title={wfNode.disabled ? 'Activar nó' : 'Desactivar nó'}
          onClick={(e) => {
            e.stopPropagation();
            onQuickToggleDisable(wfNode.id);
          }}
          className={`p-1 rounded hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer ${
            wfNode.disabled ? 'text-amber-400' : 'text-slate-300'
          }`}
        >
          <Power className="w-3 h-3" />
        </button>
        <button
          type="button"
          aria-label={`Remover nó ${wfNode.name}`}
          title="Remover nó"
          onClick={(e) => {
            e.stopPropagation();
            onQuickDelete(wfNode.id);
          }}
          className="p-1 rounded text-rose-400 hover:bg-rose-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>

      {/* Input Handle */}
      {!isTrigger && (
        <Handle
          type="target"
          id="main"
          position={Position.Left}
          className="!w-3 !h-3 !bg-slate-300 !border-2 !border-slate-900 hover:!bg-indigo-400 transition-colors"
        />
      )}

      {/* Node Header & Body */}
      <div className="pl-3.5 pr-3 py-2.5 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${catMeta.iconBgClass}`}>
              <WorkflowIcon iconKey={catalog?.iconKey} className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-white truncate">{wfNode.name}</p>
              <p className="text-[10px] text-slate-400 truncate">{catalog?.subtitle || wfNode.type}</p>
            </div>
          </div>

          {/* Validation or Trace Status */}
          <div className="flex items-center gap-1 shrink-0">
            {hasError && (
              <span
                title={errors.join(' | ')}
                aria-label={`Erro de validação: ${errors[0]}`}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[10px] font-semibold"
              >
                <AlertCircle className="w-3 h-3" />
                <span>{errors.length}</span>
              </span>
            )}
            {!hasError && trace && (
              <span
                title={trace.error || `Executado em ${trace.durationMs}ms`}
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-mono tabular-nums ${
                  trace.status === 'success'
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : trace.status === 'error'
                    ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                    : 'bg-slate-700/60 border-slate-600 text-slate-300'
                }`}
              >
                {trace.status === 'success' ? (
                  <CheckCircle2 className="w-2.5 h-2.5" />
                ) : (
                  <AlertCircle className="w-2.5 h-2.5" />
                )}
                <span>{trace.durationMs}ms</span>
              </span>
            )}
          </div>
        </div>

        {/* Multi-port Output Labels when > 1 output */}
        {outputs.length > 1 && (
          <div className="pt-1 border-t border-slate-800 space-y-1">
            {outputs.map((outKey) => (
              <div key={outKey} className="flex items-center justify-end pr-1.5 text-[10px] text-slate-400">
                <span className="font-medium">{OUTPUT_PORT_LABELS[outKey] || outKey}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Output Handles */}
      {outputs.map((outKey, idx) => {
        const topPercent =
          outputs.length === 1 ? 50 : outputs.length === 2 ? (idx === 0 ? 54 : 78) : 44 + idx * 20;
        const handleColor =
          outKey === 'true'
            ? '!bg-emerald-400'
            : outKey === 'false'
            ? '!bg-rose-400'
            : outKey === 'fallback'
            ? '!bg-amber-400'
            : '!bg-indigo-400';

        return (
          <Handle
            key={outKey}
            type="source"
            id={outKey}
            position={Position.Right}
            style={{ top: `${topPercent}%` }}
            className={`!w-3 !h-3 ${handleColor} !border-2 !border-slate-900 hover:!scale-125 transition-transform`}
          />
        );
      })}
    </div>
  );
};

const NODE_TYPES = {
  workflowNode: WorkflowNodeCard,
};

interface WorkflowStudioCanvasProps {
  nodes: N8nWorkflowNode[];
  connections: N8nWorkflowConnection[];
  selectedNodeId: string | null;
  errorsByNodeId: Record<string, string[]>;
  tracesByNodeId: Record<string, N8nNodeExecutionTrace>;
  onSelectNode: (nodeId: string | null) => void;
  onNodesPositionOrSelectChange: (updatedPositions: Record<string, { x: number; y: number }>, nextSelectedId?: string | null) => void;
  onConnectPorts: (conn: { sourceNodeId: string; sourceOutput: string; targetNodeId: string; targetInput: string }) => void;
  onRemoveConnections: (edgeIds: string[]) => void;
  onRemoveNodes: (nodeIds: string[]) => void;
  onDropCatalogNode: (type: N8nWorkflowNodeType, position: { x: number; y: number }, extraParams?: Record<string, any>) => void;
  onQuickRunNode: (nodeId: string) => void;
  onQuickDuplicateNode: (nodeId: string) => void;
  onQuickToggleDisableNode: (nodeId: string) => void;
  onAutoLayout: () => void;
  registerGetCenterFn?: (fn: () => { x: number; y: number }) => void;
}

const StudioCanvasInner: React.FC<WorkflowStudioCanvasProps> = ({
  nodes,
  connections,
  selectedNodeId,
  errorsByNodeId,
  tracesByNodeId,
  onSelectNode,
  onNodesPositionOrSelectChange,
  onConnectPorts,
  onRemoveConnections,
  onRemoveNodes,
  onDropCatalogNode,
  onQuickRunNode,
  onQuickDuplicateNode,
  onQuickToggleDisableNode,
  onAutoLayout,
  registerGetCenterFn,
}) => {
  const { zoomIn, zoomOut, fitView, screenToFlowPosition } = useReactFlow();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);

  useEffect(() => {
    if (!registerGetCenterFn) return;
    registerGetCenterFn(() => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return { x: 300, y: 200 };
      const pt = screenToFlowPosition({
        x: rect.left + rect.width / 2 - 120,
        y: rect.top + rect.height / 2 - 40,
      });
      return { x: Math.round(pt.x), y: Math.round(pt.y) };
    });
  }, [registerGetCenterFn, screenToFlowPosition]);

  const rfNodes = useMemo<Node<WorkflowNodeCardData>[]>(
    () =>
      nodes.map((wfNode) => ({
        id: wfNode.id,
        type: 'workflowNode',
        position: wfNode.position,
        selected: wfNode.id === selectedNodeId,
        data: {
          wfNode,
          catalog: WORKFLOW_NODE_MAP[wfNode.type],
          errors: errorsByNodeId[wfNode.id] || [],
          trace: tracesByNodeId[wfNode.id],
          isSelected: wfNode.id === selectedNodeId,
          onQuickRun: onQuickRunNode,
          onQuickDuplicate: onQuickDuplicateNode,
          onQuickToggleDisable: onQuickToggleDisableNode,
          onQuickDelete: (nid: string) => onRemoveNodes([nid]),
        },
      })),
    [
      nodes,
      selectedNodeId,
      errorsByNodeId,
      tracesByNodeId,
      onQuickRunNode,
      onQuickDuplicateNode,
      onQuickToggleDisableNode,
      onRemoveNodes,
    ]
  );

  const rfEdges = useMemo<Edge[]>(
    () =>
      connections.map((conn) => {
        const isTrue = conn.sourceOutput === 'true';
        const isFalse = conn.sourceOutput === 'false';
        const edgeSelected = selectedEdgeIds.includes(conn.id);
        const strokeColor = edgeSelected
          ? '#a5b4fc'
          : isTrue
          ? '#34d399'
          : isFalse
          ? '#fb7185'
          : '#6366f1';

        const labelText =
          conn.sourceOutput === 'main' ? undefined : OUTPUT_PORT_LABELS[conn.sourceOutput] || conn.sourceOutput;

        return {
          id: conn.id,
          source: conn.sourceNodeId,
          sourceHandle: conn.sourceOutput || 'main',
          target: conn.targetNodeId,
          targetHandle: conn.targetInput || 'main',
          type: 'smoothstep',
          animated: Boolean(tracesByNodeId[conn.sourceNodeId]?.status === 'success'),
          selected: edgeSelected,
          label: labelText,
          labelStyle: { fill: '#e2e8f0', fontSize: 10, fontWeight: 600 },
          labelBgStyle: { fill: '#0f172a', fillOpacity: 0.9 },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 4,
          style: {
            stroke: strokeColor,
            strokeWidth: edgeSelected ? 3 : 2,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: strokeColor,
          },
        };
      }),
    [connections, selectedEdgeIds, tracesByNodeId]
  );

  const handleNodesChange = useCallback(
    (changes: NodeChangeset<Node<WorkflowNodeCardData>>) => {
      const next = changes.applyTo(rfNodes);
      const posUpdates: Record<string, { x: number; y: number }> = {};
      let moved = false;
      const removedIds: string[] = [];
      let nextSelect: string | null | undefined = undefined;

      for (const ch of changes.toArray()) {
        if (ch.type === 'position' && ch.position) {
          moved = true;
          posUpdates[ch.id] = { x: Math.round(ch.position.x), y: Math.round(ch.position.y) };
        } else if (ch.type === 'remove') {
          removedIds.push(ch.id);
        } else if (ch.type === 'select' && ch.selected) {
          nextSelect = ch.id;
        }
      }

      if (removedIds.length > 0) {
        onRemoveNodes(removedIds);
        return;
      }

      if (moved) {
        for (const n of next) {
          if (!posUpdates[n.id]) {
            posUpdates[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
          }
        }
        onNodesPositionOrSelectChange(posUpdates, nextSelect);
      } else if (nextSelect !== undefined) {
        onSelectNode(nextSelect);
      }
    },
    [rfNodes, onNodesPositionOrSelectChange, onRemoveNodes, onSelectNode]
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChangeset<Edge>) => {
      const next = changes.applyTo(rfEdges);
      const removed = changes
        .toArray()
        .filter((c) => c.type === 'remove')
        .map((c) => c.id);
      if (removed.length > 0) {
        onRemoveConnections(removed);
      }
      setSelectedEdgeIds(next.filter((e) => e.selected).map((e) => e.id));
    },
    [rfEdges, onRemoveConnections]
  );

  const handleConnect = useCallback(
    (params: Connection) => {
      if (!params.source || !params.target || params.source === params.target) return;
      onConnectPorts({
        sourceNodeId: params.source,
        sourceOutput: params.sourceHandle || 'main',
        targetNodeId: params.target,
        targetInput: params.targetHandle || 'main',
      });
    },
    [onConnectPorts]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('application/sge-workflow-node')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      const raw = e.dataTransfer.getData('application/sge-workflow-node');
      if (!raw) return;
      e.preventDefault();
      try {
        const parsed = JSON.parse(raw) as { type: N8nWorkflowNodeType; extraParams?: Record<string, any> };
        const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
        onDropCatalogNode(
          parsed.type,
          { x: Math.round(pos.x - 120), y: Math.round(pos.y - 30) },
          parsed.extraParams
        );
      } catch {}
    },
    [screenToFlowPosition, onDropCatalogNode]
  );

  return (
    <div
      ref={wrapperRef}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className="relative flex-1 w-full h-full min-h-0 bg-slate-950 overflow-hidden"
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onNodeClick={(_e, node) => onSelectNode(node.id)}
        onPaneClick={() => {
          onSelectNode(null);
          setSelectedEdgeIds([]);
        }}
        snapToGrid={snapToGrid}
        snapGrid={[16, 16]}
        connectionLineType={ConnectionLineType.SmoothStep}
        fitView
        fitViewOptions={{ padding: 0.25 }}
        minZoom={0.25}
        maxZoom={2}
        deleteKeyCode={['Delete', 'Backspace']}
        selectionOnDrag
        panOnDrag={[1, 2]}
        zoomOnScroll
        className="w-full h-full"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#334155" />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => {
            const d = n.data as WorkflowNodeCardData | undefined;
            return WORKFLOW_CATEGORY_MAP[d?.catalog?.category || 'utility'].accentHex;
          }}
          maskColor="rgba(2, 6, 23, 0.72)"
        />
      </ReactFlow>

      {/* Canvas Floating Controls Toolbar */}
      <div className="absolute bottom-4 left-4 z-10 flex items-center gap-1 rounded-xl border border-slate-700/80 bg-slate-900/95 p-1 shadow-xl">
        <button
          type="button"
          onClick={() => void zoomOut({ duration: 150 })}
          aria-label="Reduzir zoom"
          title="Reduzir zoom"
          className="p-1.5 rounded-lg text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void zoomIn({ duration: 150 })}
          aria-label="Ampliar zoom"
          title="Ampliar zoom"
          className="p-1.5 rounded-lg text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void fitView({ padding: 0.25, duration: 200 })}
          aria-label="Ajustar visualização ao ecrã"
          title="Ajustar visualização (Fit View)"
          className="p-1.5 rounded-lg text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
        <span className="w-px h-4 bg-slate-700 mx-0.5" />
        <button
          type="button"
          onClick={() => setSnapToGrid((s) => !s)}
          aria-label={snapToGrid ? 'Desactivar encaixe na grelha' : 'Activar encaixe na grelha'}
          title={snapToGrid ? 'Encaixe na grelha activo' : 'Encaixe na grelha inactivo'}
          className={`px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer ${
            snapToGrid ? 'bg-indigo-600/30 text-indigo-200 border border-indigo-500/40' : 'text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Grid3X3 className="w-3 h-3" />
          <span className="hidden sm:inline">Grelha</span>
        </button>
        <button
          type="button"
          onClick={onAutoLayout}
          aria-label="Organizar nós automaticamente"
          title="Auto-organizar grafo"
          className="px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-200 hover:bg-slate-800 flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <LayoutGrid className="w-3 h-3" />
          <span className="hidden sm:inline">Organizar</span>
        </button>

        {selectedEdgeIds.length > 0 && (
          <>
            <span className="w-px h-4 bg-slate-700 mx-0.5" />
            <button
              type="button"
              onClick={() => {
                onRemoveConnections(selectedEdgeIds);
                setSelectedEdgeIds([]);
              }}
              aria-label="Remover ligação seleccionada"
              className="px-2 py-1 rounded-lg bg-rose-600/20 border border-rose-500/40 text-rose-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Remover ligação</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export const WorkflowStudioCanvas = StudioCanvasInner;
