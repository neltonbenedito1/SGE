import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ReactFlowProvider } from '@xyflow/react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  PanelRightOpen,
  Power,
  Redo2,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Undo2,
  Workflow,
  X,
} from 'lucide-react';
import {
  WORKFLOW_NODE_MAP,
  createDefaultN8nTemplate,
  isNodeAllowedForPlan,
  resolveTenantPlanTier,
} from '../../shared/workflowCatalog';
import { isWorkflowTriggerNodeType, validateWorkflowGraph } from '../../shared/workflowValidation';
import { WorkflowPaletteSidebar } from './workflow/WorkflowPaletteSidebar';
import { WorkflowStudioCanvas } from './workflow/WorkflowStudioCanvas';
import { WorkflowNodeInspector } from './workflow/WorkflowNodeInspector';
import { WorkflowExecutionConsole } from './workflow/WorkflowExecutionConsole';
import type {
  N8nNodeExecutionTrace,
  N8nWorkflowConnection,
  N8nWorkflowDefinition,
  N8nWorkflowExecutionResult,
  N8nWorkflowNode,
  N8nWorkflowNodeType,
  SupportAiAgentWithConfig,
  TenantPluginRecord,
  TenantWebhookCreatedResult,
  TenantWebhookRecord,
  WorkflowTenantOption,
  WorkflowVersionRecord,
} from '../../types';

interface N8nWorkflowStudioProps {
  agentItem: SupportAiAgentWithConfig;
  buildAdminHeaders: (includeJson?: boolean) => Promise<Record<string, string>>;
  tenantsList?: WorkflowTenantOption[];
  onClose: () => void;
  onAgentUpdated: (updated: SupportAiAgentWithConfig) => void;
  showNotification?: (message: string, type?: 'sucesso' | 'erro' | 'info') => void;
}

const LEFT_WIDTH_KEY = 'sge_n8n_left_w';
const RIGHT_WIDTH_KEY = 'sge_n8n_right_w';
const INSPECTOR_FLOAT_KEY = 'sge_n8n_inspector_float';

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num)) return Math.min(max, Math.max(min, num));
  } catch {}
  return fallback;
}

function cloneWorkflow(wf: N8nWorkflowDefinition): N8nWorkflowDefinition {
  return JSON.parse(JSON.stringify(wf));
}

function makeUniqueNodeId(type: N8nWorkflowNodeType): string {
  const short = type.replace(/_trigger$/, '').slice(0, 6);
  return `n_${short}_${Date.now().toString(36).slice(-4)}_${Math.random().toString(36).slice(2, 5)}`;
}

export const N8nWorkflowStudio: React.FC<N8nWorkflowStudioProps> = ({
  agentItem,
  buildAdminHeaders,
  tenantsList = [],
  onClose,
  onAgentUpdated,
  showNotification,
}) => {
  const { agent, config } = agentItem;

  const initialWorkflow = useMemo<N8nWorkflowDefinition>(() => {
    if (config.n8n_workflow && Array.isArray(config.n8n_workflow.nodes) && config.n8n_workflow.nodes.length > 0) {
      return cloneWorkflow(config.n8n_workflow);
    }
    return createDefaultN8nTemplate(agent.nome, config.modelo);
  }, [agent.nome, config.modelo, config.n8n_workflow]);

  const [workflow, setWorkflow] = useState<N8nWorkflowDefinition>(initialWorkflow);
  const [webhookUrl, setWebhookUrl] = useState<string>(config.n8n_webhook_url || '');
  const [savedSnapshotHash, setSavedSnapshotHash] = useState<string>(() =>
    JSON.stringify({ wf: initialWorkflow, url: config.n8n_webhook_url || '' })
  );

  // History for Undo/Redo
  const [undoStack, setUndoStack] = useState<N8nWorkflowDefinition[]>([]);
  const [redoStack, setRedoStack] = useState<N8nWorkflowDefinition[]>([]);
  const clipboardNodeRef = useRef<N8nWorkflowNode | null>(null);

  // Selection & UI state
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialWorkflow.nodes[0]?.id || null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorMode, setInspectorMode] = useState<'docked' | 'floating'>(() => {
    try {
      return localStorage.getItem(INSPECTOR_FLOAT_KEY) === '1' ? 'floating' : 'docked';
    } catch {
      return 'docked';
    }
  });
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'palette' | 'inspector'>('none');

  // Resizable sidebars (desktop lg+)
  const [leftWidth, setLeftWidth] = useState<number>(() => readStoredWidth(LEFT_WIDTH_KEY, 276, 220, 360));
  const [rightWidth, setRightWidth] = useState<number>(() => readStoredWidth(RIGHT_WIDTH_KEY, 384, 320, 640));

  // Bottom console
  const [consoleCollapsed, setConsoleCollapsed] = useState(true);
  const [consoleTab, setConsoleTab] = useState<'execucao' | 'n8n' | 'versoes'>('execucao');

  // Execution & testing state
  const [testTenantId, setTestTenantId] = useState<string>(agent.tenant_id || 'global');
  const [testRole, setTestRole] = useState<string>('tenant_admin');
  const [testSubject, setTestSubject] = useState<string>('Dúvida sobre emissão de recibo');
  const [testMessage, setTestMessage] = useState<string>('Como posso emitir o recibo de propina do 2º trimestre?');
  const [executing, setExecuting] = useState(false);
  const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
  const [executionResult, setExecutionResult] = useState<N8nWorkflowExecutionResult | null>(null);
  const [singleNodeTraces, setSingleNodeTraces] = useState<Record<string, N8nNodeExecutionTrace>>({});

  // Save & Close confirmation state
  const [saving, setSaving] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  // Tenant Webhooks, Plugins, Versions
  const [webhooks, setWebhooks] = useState<TenantWebhookRecord[]>([]);
  const [plugins, setPlugins] = useState<TenantPluginRecord[]>([]);
  const [loadingResources, setLoadingResources] = useState(false);
  const [versions, setVersions] = useState<WorkflowVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  const getCenterRef = useRef<() => { x: number; y: number }>(() => ({ x: 320, y: 200 }));

  const notify = useCallback(
    (msg: string, type: 'sucesso' | 'erro' | 'info' = 'info') => {
      if (showNotification) showNotification(msg, type);
    },
    [showNotification]
  );

  // Active tenant context & plan tier
  const activeTenantId = useMemo(
    () => (agent.tenant_id && agent.tenant_id !== 'global' ? agent.tenant_id : testTenantId || 'global'),
    [agent.tenant_id, testTenantId]
  );

  const selectedTenantObj = useMemo(
    () => tenantsList.find((t) => t.id === activeTenantId),
    [tenantsList, activeTenantId]
  );

  const tenantPlanTier = useMemo(
    () =>
      activeTenantId === 'global'
        ? 'enterprise'
        : resolveTenantPlanTier(selectedTenantObj?.plano_id, selectedTenantObj?.plano_nome),
    [activeTenantId, selectedTenantObj]
  );

  // Dirty & Validation state
  const isDirty = useMemo(
    () => JSON.stringify({ wf: workflow, url: webhookUrl.trim() }) !== savedSnapshotHash,
    [workflow, webhookUrl, savedSnapshotHash]
  );

  const validation = useMemo(() => validateWorkflowGraph(workflow), [workflow]);

  const tracesByNodeId = useMemo(() => {
    const map: Record<string, N8nNodeExecutionTrace> = { ...singleNodeTraces };
    if (executionResult?.traces) {
      for (const tr of executionResult.traces) {
        map[tr.nodeId] = tr;
      }
    }
    return map;
  }, [executionResult, singleNodeTraces]);

  const selectedNode = useMemo(
    () => workflow.nodes.find((n) => n.id === selectedNodeId) || null,
    [workflow.nodes, selectedNodeId]
  );

  // Commit workflow mutation with Undo/Redo snapshot
  const commitWorkflowChange = useCallback(
    (updater: (prev: N8nWorkflowDefinition) => N8nWorkflowDefinition, recordHistory = true) => {
      setWorkflow((prev) => {
        if (recordHistory) {
          setUndoStack((hist) => [...hist.slice(-39), cloneWorkflow(prev)]);
          setRedoStack([]);
        }
        return updater(prev);
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setWorkflow((curr) => {
        setRedoStack((r) => [...r.slice(-39), cloneWorkflow(curr)]);
        return previous;
      });
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setWorkflow((curr) => {
        setUndoStack((u) => [...u.slice(-39), cloneWorkflow(curr)]);
        return next;
      });
      return prev.slice(0, -1);
    });
  }, []);

  // Load Tenant Webhooks & Plugins
  const fetchTenantResources = useCallback(async () => {
    setLoadingResources(true);
    try {
      const headers = await buildAdminHeaders(false);
      const q = encodeURIComponent(activeTenantId);
      const [whRes, plRes] = await Promise.all([
        fetch(`/api/superadmin/assistant/workflow-webhooks?tenant_id=${q}`, { headers, credentials: 'include' }),
        fetch(`/api/superadmin/assistant/workflow-plugins?tenant_id=${q}`, { headers, credentials: 'include' }),
      ]);
      const whData = await whRes.json().catch(() => ({}));
      const plData = await plRes.json().catch(() => ({}));
      if (whRes.ok && Array.isArray(whData.items)) setWebhooks(whData.items);
      if (plRes.ok && Array.isArray(plData.items)) setPlugins(plData.items);
    } catch {} finally {
      setLoadingResources(false);
    }
  }, [activeTenantId, buildAdminHeaders]);

  // Load Workflow Versions
  const fetchVersions = useCallback(async () => {
    setLoadingVersions(true);
    try {
      const headers = await buildAdminHeaders(false);
      const res = await fetch(`/api/superadmin/assistant/ai-agents/${agent.id}/workflow/versions`, {
        headers,
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.items)) {
        setVersions(data.items);
      }
    } catch {} finally {
      setLoadingVersions(false);
    }
  }, [agent.id, buildAdminHeaders]);

  useEffect(() => {
    void fetchTenantResources();
  }, [fetchTenantResources]);

  useEffect(() => {
    void fetchVersions();
  }, [fetchVersions]);

  // Add node at center or drop coordinate
  const addNodeAtPosition = useCallback(
    (
      type: N8nWorkflowNodeType,
      position?: { x: number; y: number },
      extraParams?: Record<string, any>,
      customName?: string
    ) => {
      const catalogItem = WORKFLOW_NODE_MAP[type];
      if (!catalogItem) return;
      if (!isNodeAllowedForPlan(catalogItem, tenantPlanTier)) {
        notify(`Recurso disponível apenas a partir de planos superiores ao actual.`, 'info');
        return;
      }

      const targetPos = position || getCenterRef.current();
      const newId = makeUniqueNodeId(type);
      const newNode: N8nWorkflowNode = {
        id: newId,
        type,
        name: customName || catalogItem.label,
        position: {
          x: Math.round(targetPos.x + (Math.random() * 24 - 12)),
          y: Math.round(targetPos.y + (Math.random() * 24 - 12)),
        },
        parameters: {
          ...JSON.parse(JSON.stringify(catalogItem.defaultParams || {})),
          ...(extraParams || {}),
        },
      };

      commitWorkflowChange((prev) => ({
        ...prev,
        nodes: [...prev.nodes, newNode],
      }));
      setSelectedNodeId(newId);
      setInspectorOpen(true);
      setMobileDrawer('none');
    },
    [tenantPlanTier, notify, commitWorkflowChange]
  );

  // Canvas operations
  const handleNodesPosOrSelect = useCallback(
    (updatedPositions: Record<string, { x: number; y: number }>, nextSelectedId?: string | null) => {
      setWorkflow((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (updatedPositions[n.id] ? { ...n, position: updatedPositions[n.id] } : n)),
      }));
      if (nextSelectedId !== undefined) {
        setSelectedNodeId(nextSelectedId);
        if (nextSelectedId) setInspectorOpen(true);
      }
    },
    []
  );

  const handleConnectPorts = useCallback(
    (conn: { sourceNodeId: string; sourceOutput: string; targetNodeId: string; targetInput: string }) => {
      commitWorkflowChange((prev) => {
        const exists = prev.connections.some(
          (c) =>
            c.sourceNodeId === conn.sourceNodeId &&
            c.sourceOutput === conn.sourceOutput &&
            c.targetNodeId === conn.targetNodeId &&
            c.targetInput === conn.targetInput
        );
        if (exists) return prev;
        const newConn: N8nWorkflowConnection = {
          id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          sourceNodeId: conn.sourceNodeId,
          sourceOutput: conn.sourceOutput,
          targetNodeId: conn.targetNodeId,
          targetInput: conn.targetInput || 'main',
        };
        return {
          ...prev,
          connections: [...prev.connections, newConn],
        };
      });
    },
    [commitWorkflowChange]
  );

  const handleRemoveConnections = useCallback(
    (edgeIds: string[]) => {
      if (edgeIds.length === 0) return;
      const set = new Set(edgeIds);
      commitWorkflowChange((prev) => ({
        ...prev,
        connections: prev.connections.filter((c) => !set.has(c.id)),
      }));
    },
    [commitWorkflowChange]
  );

  const handleRemoveNodes = useCallback(
    (nodeIds: string[]) => {
      if (nodeIds.length === 0) return;
      const set = new Set(nodeIds);
      commitWorkflowChange((prev) => ({
        ...prev,
        nodes: prev.nodes.filter((n) => !set.has(n.id)),
        connections: prev.connections.filter((c) => !set.has(c.sourceNodeId) && !set.has(c.targetNodeId)),
      }));
      setSelectedNodeId((curr) => (curr && set.has(curr) ? null : curr));
    },
    [commitWorkflowChange]
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      const target = workflow.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const newId = makeUniqueNodeId(target.type);
      const copyNode: N8nWorkflowNode = {
        ...JSON.parse(JSON.stringify(target)),
        id: newId,
        name: `${target.name} (cópia)`,
        position: { x: target.position.x + 48, y: target.position.y + 48 },
      };
      commitWorkflowChange((prev) => ({
        ...prev,
        nodes: [...prev.nodes, copyNode],
      }));
      setSelectedNodeId(newId);
      setInspectorOpen(true);
    },
    [workflow.nodes, commitWorkflowChange]
  );

  const handleToggleDisableNode = useCallback(
    (nodeId: string) => {
      commitWorkflowChange((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, disabled: !n.disabled } : n)),
      }));
    },
    [commitWorkflowChange]
  );

  const handleUpdateNode = useCallback(
    (nodeId: string, updater: (prev: N8nWorkflowNode) => N8nWorkflowNode) => {
      setWorkflow((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === nodeId ? updater(n) : n)),
      }));
    },
    []
  );

  // Auto-layout topological layers
  const handleAutoLayout = useCallback(() => {
    commitWorkflowChange((prev) => {
      const triggers = prev.nodes.filter((n) => isWorkflowTriggerNodeType(n.type));
      const notes = prev.nodes.filter((n) => n.type === 'sticky_note');
      const adj = new Map<string, string[]>();
      prev.nodes.forEach((n) => adj.set(n.id, []));
      prev.connections.forEach((c) => {
        const list = adj.get(c.sourceNodeId);
        if (list) list.push(c.targetNodeId);
      });

      const depth = new Map<string, number>();
      const queue: string[] = [];
      for (const trg of triggers) {
        depth.set(trg.id, 0);
        queue.push(trg.id);
      }
      while (queue.length > 0) {
        const u = queue.shift()!;
        const d = depth.get(u) || 0;
        for (const v of adj.get(u) || []) {
          if ((depth.get(v) ?? -1) < d + 1 && d < 20) {
            depth.set(v, d + 1);
            queue.push(v);
          }
        }
      }

      const layers = new Map<number, N8nWorkflowNode[]>();
      for (const n of prev.nodes) {
        if (n.type === 'sticky_note') continue;
        const col = depth.get(n.id) ?? (isWorkflowTriggerNodeType(n.type) ? 0 : 1);
        if (!layers.has(col)) layers.set(col, []);
        layers.get(col)!.push(n);
      }

      const posMap = new Map<string, { x: number; y: number }>();
      Array.from(layers.entries()).forEach(([col, list]) => {
        list.forEach((n, rowIdx) => {
          posMap.set(n.id, { x: 48 + col * 310, y: 64 + rowIdx * 175 });
        });
      });

      notes.forEach((n, idx) => {
        posMap.set(n.id, { x: 48 + idx * 270, y: 460 });
      });

      return {
        ...prev,
        nodes: prev.nodes.map((n) => ({
          ...n,
          position: posMap.get(n.id) || n.position,
        })),
      };
    });
  }, [commitWorkflowChange]);

  // Save Workflow (Draft or Save & Activate)
  const handleSaveWorkflow = useCallback(
    async (activate: boolean) => {
      if (activate && !validation.valid && !webhookUrl.trim()) {
        setErrorBanner('Corrija os erros do grafo ou informe uma URL Webhook n8n externa antes de activar.');
        setConsoleTab('n8n');
        setConsoleCollapsed(false);
        const firstIssueNode = validation.issues.find((i) => i.severity === 'error' && i.nodeId)?.nodeId;
        if (firstIssueNode) {
          setSelectedNodeId(firstIssueNode);
          setInspectorOpen(true);
        }
        return;
      }

      setSaving(true);
      setErrorBanner('');
      try {
        const headers = await buildAdminHeaders(true);
        const nextWorkflow: N8nWorkflowDefinition = {
          ...workflow,
          active: activate ? true : workflow.active,
        };
        const res = await fetch(`/api/superadmin/assistant/ai-agents/${agent.id}/workflow`, {
          method: 'PUT',
          headers,
          credentials: 'include',
          body: JSON.stringify({
            n8n_workflow: nextWorkflow,
            n8n_webhook_url: webhookUrl.trim(),
            activate,
            versionLabel: activate ? 'Activação do fluxo' : 'Rascunho guardado',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || data.message || 'Falha ao guardar fluxo n8n.');

        const updatedItem = data.item as SupportAiAgentWithConfig;
        const savedWf = updatedItem.config.n8n_workflow || nextWorkflow;
        setWorkflow(savedWf);
        setWebhookUrl(updatedItem.config.n8n_webhook_url || '');
        setSavedSnapshotHash(
          JSON.stringify({ wf: savedWf, url: updatedItem.config.n8n_webhook_url || '' })
        );
        onAgentUpdated(updatedItem);
        void fetchVersions();
        notify(
          activate ? 'Fluxo n8n guardado e agente activado com sucesso.' : 'Rascunho do fluxo n8n guardado.',
          'sucesso'
        );
      } catch (err: any) {
        const msg = err?.message || 'Erro ao guardar fluxo n8n.';
        setErrorBanner(msg);
        notify(msg, 'erro');
      } finally {
        setSaving(false);
      }
    },
    [
      validation,
      webhookUrl,
      workflow,
      agent.id,
      buildAdminHeaders,
      onAgentUpdated,
      fetchVersions,
      notify,
    ]
  );

  // Execute Full Workflow Sandbox
  const handleExecuteWorkflow = useCallback(async () => {
    setExecuting(true);
    setErrorBanner('');
    setConsoleTab('execucao');
    setConsoleCollapsed(false);
    try {
      const headers = await buildAdminHeaders(true);
      const res = await fetch(`/api/superadmin/assistant/ai-agents/${agent.id}/workflow/execute`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          n8n_workflow: workflow,
          assunto: testSubject.trim() || 'Execução de teste n8n',
          mensagem: testMessage.trim() || 'Consulta de teste do estúdio n8n',
          tenant_id: testTenantId || 'global',
          role: testRole || 'tenant_admin',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Erro ao executar fluxo n8n.');
      setExecutionResult(data.execution || null);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Falha ao executar fluxo n8n.');
    } finally {
      setExecuting(false);
    }
  }, [agent.id, workflow, testSubject, testMessage, testTenantId, testRole, buildAdminHeaders]);

  // Execute Single Node
  const handleExecuteSingleNode = useCallback(
    async (nodeId: string) => {
      const target = workflow.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      setRunningNodeId(nodeId);
      setErrorBanner('');
      try {
        const headers = await buildAdminHeaders(true);
        const latestInput =
          tracesByNodeId[nodeId]?.input ||
          executionResult?.traces?.[executionResult.traces.length - 1]?.output ||
          {};
        const res = await fetch(`/api/superadmin/assistant/ai-agents/${agent.id}/workflow/execute-node`, {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify({
            node: target,
            inputData: latestInput,
            assunto: testSubject.trim() || 'Teste unitário de nó',
            mensagem: testMessage.trim() || 'Consulta de teste unitário',
            tenant_id: testTenantId || 'global',
            role: testRole || 'tenant_admin',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao executar nó.');
        if (data.trace) {
          setSingleNodeTraces((prev) => ({ ...prev, [nodeId]: data.trace }));
          notify(`Nó "${target.name}" executado em ${data.trace.durationMs}ms.`, 'sucesso');
        }
      } catch (err: any) {
        const msg = err?.message || 'Falha ao executar nó individual.';
        setErrorBanner(msg);
        notify(msg, 'erro');
      } finally {
        setRunningNodeId(null);
      }
    },
    [workflow.nodes, buildAdminHeaders, tracesByNodeId, executionResult, agent.id, testSubject, testMessage, testTenantId, testRole, notify]
  );

  // Version snapshots & restore
  const handleCreateVersionSnapshot = useCallback(
    async (label: string, isDraft: boolean) => {
      try {
        const headers = await buildAdminHeaders(true);
        const res = await fetch(`/api/superadmin/assistant/ai-agents/${agent.id}/workflow/versions`, {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify({
            n8n_workflow: workflow,
            n8n_webhook_url: webhookUrl.trim(),
            label,
            is_draft: isDraft,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao criar snapshot.');
        await fetchVersions();
        notify('Snapshot do fluxo guardado no histórico de versões.', 'sucesso');
      } catch (err: any) {
        notify(err?.message || 'Erro ao guardar versão.', 'erro');
      }
    },
    [agent.id, workflow, webhookUrl, buildAdminHeaders, fetchVersions, notify]
  );

  const handleRestoreVersion = useCallback(
    async (versionId: string) => {
      try {
        const headers = await buildAdminHeaders(true);
        const res = await fetch(
          `/api/superadmin/assistant/ai-agents/${agent.id}/workflow/versions/${versionId}/restore`,
          { method: 'POST', headers, credentials: 'include' }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao restaurar versão.');
        const updatedItem = data.item as SupportAiAgentWithConfig;
        const restoredWf = updatedItem.config.n8n_workflow || workflow;
        setUndoStack((prev) => [...prev.slice(-39), cloneWorkflow(workflow)]);
        setWorkflow(restoredWf);
        setWebhookUrl(updatedItem.config.n8n_webhook_url || '');
        setSavedSnapshotHash(
          JSON.stringify({ wf: restoredWf, url: updatedItem.config.n8n_webhook_url || '' })
        );
        onAgentUpdated(updatedItem);
        await fetchVersions();
        notify('Versão restaurada com sucesso.', 'sucesso');
      } catch (err: any) {
        notify(err?.message || 'Falha ao restaurar versão.', 'erro');
      }
    },
    [agent.id, workflow, buildAdminHeaders, onAgentUpdated, fetchVersions, notify]
  );

  // Webhooks & Plugins CRUD handlers
  const handleCreateWebhook = async (payload: {
    nome: string;
    direcao: 'entrada' | 'saida';
    url?: string;
    descricao?: string;
  }): Promise<TenantWebhookCreatedResult | null> => {
    const headers = await buildAdminHeaders(true);
    const res = await fetch('/api/superadmin/assistant/workflow-webhooks', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ ...payload, tenant_id: activeTenantId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erro ao criar webhook.');
    await fetchTenantResources();
    notify('Webhook criado com segredo HMAC.', 'sucesso');
    return data as TenantWebhookCreatedResult;
  };

  const handleToggleWebhook = async (wh: TenantWebhookRecord) => {
    try {
      const headers = await buildAdminHeaders(true);
      await fetch(`/api/superadmin/assistant/workflow-webhooks/${wh.id}`, {
        method: 'PATCH',
        headers,
        credentials: 'include',
        body: JSON.stringify({ ativo: !wh.ativo }),
      });
      await fetchTenantResources();
    } catch {}
  };

  const handleDeleteWebhook = async (webhookId: string) => {
    try {
      const headers = await buildAdminHeaders(false);
      await fetch(`/api/superadmin/assistant/workflow-webhooks/${webhookId}`, {
        method: 'DELETE',
        headers,
        credentials: 'include',
      });
      await fetchTenantResources();
      notify('Webhook eliminado.', 'info');
    } catch {}
  };

  const handleCreatePlugin = async (payload: {
    nome: string;
    tipo: TenantPluginRecord['tipo'];
    endpoint_url?: string;
    versao?: string;
    descricao?: string;
  }): Promise<TenantPluginRecord | null> => {
    const headers = await buildAdminHeaders(true);
    const res = await fetch('/api/superadmin/assistant/workflow-plugins', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ ...payload, tenant_id: activeTenantId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erro ao registar plugin.');
    await fetchTenantResources();
    notify('Plugin registado com sucesso.', 'sucesso');
    return data.item as TenantPluginRecord;
  };

  const handleTogglePlugin = async (pl: TenantPluginRecord) => {
    try {
      const headers = await buildAdminHeaders(true);
      await fetch(`/api/superadmin/assistant/workflow-plugins/${pl.id}`, {
        method: 'PATCH',
        headers,
        credentials: 'include',
        body: JSON.stringify({ ativo: !pl.ativo }),
      });
      await fetchTenantResources();
    } catch {}
  };

  const handleDeletePlugin = async (pluginId: string) => {
    try {
      const headers = await buildAdminHeaders(false);
      await fetch(`/api/superadmin/assistant/workflow-plugins/${pluginId}`, {
        method: 'DELETE',
        headers,
        credentials: 'include',
      });
      await fetchTenantResources();
      notify('Plugin removido.', 'info');
    } catch {}
  };

  // Splitter Drag Helpers (Mouse + Touch)
  const startSplitterDrag = (side: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const origW = side === 'left' ? leftWidth : rightWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') {
        const next = Math.min(360, Math.max(220, origW + dx));
        setLeftWidth(next);
        try {
          localStorage.setItem(LEFT_WIDTH_KEY, String(next));
        } catch {}
      } else {
        const next = Math.min(640, Math.max(320, origW - dx));
        setRightWidth(next);
        try {
          localStorage.setItem(RIGHT_WIDTH_KEY, String(next));
        } catch {}
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Request Close (respect dirty guard)
  const requestClose = useCallback(() => {
    if (isDirty) {
      setConfirmCloseOpen(true);
    } else {
      onClose();
    }
  }, [isDirty, onClose]);

  // Scoped Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveWorkflow(false);
        return;
      }

      if (isEditingText) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedNode) {
        clipboardNodeRef.current = JSON.parse(JSON.stringify(selectedNode));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardNodeRef.current) {
        e.preventDefault();
        const clip = clipboardNodeRef.current;
        addNodeAtPosition(
          clip.type,
          { x: clip.position.x + 56, y: clip.position.y + 56 },
          clip.parameters,
          `${clip.name} (cópia)`
        );
        return;
      }
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSaveWorkflow, handleUndo, handleRedo, selectedNode, addNodeAtPosition, isFullscreen]);

  const errorCount = validation.issues.filter((i) => i.severity === 'error').length;

  const studioTree = (
    <div
      className={`n8n-studio-root flex flex-col overflow-hidden bg-slate-950 text-slate-100 ${
        isFullscreen
          ? 'fixed inset-0 z-[130] w-screen h-screen rounded-none border-0'
          : 'h-[calc(100vh-148px)] min-h-[600px] w-full rounded-2xl border border-slate-800 shadow-2xl'
      }`}
    >
      {/* Top Studio Header */}
      <header className="shrink-0 px-3 sm:px-4 py-2.5 border-b border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={requestClose}
            aria-label="Voltar à lista de agentes"
            className="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Voltar</span>
          </button>

          <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 flex items-center justify-center shrink-0">
            <Workflow className="w-4 h-4" />
          </div>

          <div className="min-w-0 flex-1 max-w-md">
            <input
              type="text"
              aria-label="Nome do workflow"
              value={workflow.name}
              onChange={(e) => setWorkflow((prev) => ({ ...prev, name: e.target.value }))}
              className="w-full bg-transparent text-sm font-bold text-white border border-transparent hover:border-slate-700 focus:border-indigo-500 focus:bg-slate-950 rounded px-2 py-0.5 focus:outline-none truncate"
            />
            <p className="text-[11px] text-slate-400 px-2 truncate">
              Agente: <span className="text-slate-200 font-medium">{agent.nome}</span> · Estado:{' '}
              <span className={agent.estado === 'activo' ? 'text-emerald-400 font-semibold' : 'text-amber-300 font-semibold'}>
                {agent.estado}
              </span>
            </p>
          </div>

          {/* Workflow Health Status */}
          <button
            type="button"
            onClick={() => {
              setConsoleTab('n8n');
              setConsoleCollapsed(false);
            }}
            className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold shrink-0 cursor-pointer ${
              errorCount === 0
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-200 hover:bg-rose-500/25'
            }`}
          >
            {errorCount === 0 ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Pronto</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{errorCount} {errorCount === 1 ? 'erro no grafo' : 'erros no grafo'}</span>
              </>
            )}
          </button>

          {isDirty && (
            <span className="hidden xl:inline-flex items-center px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-200 shrink-0">
              Por guardar
            </span>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {/* Mobile / Tablet Drawer Toggles */}
          <button
            type="button"
            onClick={() => setMobileDrawer((d) => (d === 'palette' ? 'none' : 'palette'))}
            className="lg:hidden px-2.5 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
          >
            <PanelLeftOpen className="w-3.5 h-3.5" />
            <span>Recursos</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileDrawer((d) => (d === 'inspector' ? 'none' : 'inspector'))}
            className="lg:hidden px-2.5 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Propriedades</span>
          </button>

          {/* Undo / Redo */}
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="Desfazer (Ctrl+Z)"
            aria-label="Desfazer última alteração"
            className="p-1.5 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title="Refazer (Ctrl+Y)"
            aria-label="Refazer alteração"
            className="p-1.5 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          {!inspectorOpen && (
            <button
              type="button"
              onClick={() => setInspectorOpen(true)}
              aria-label="Abrir painel de propriedades"
              className="hidden lg:inline-flex px-2.5 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 items-center gap-1 cursor-pointer"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              <span>Propriedades</span>
            </button>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveWorkflow(false)}
            className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Guardar</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveWorkflow(true)}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Power className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Guardar e Activar</span>
            <span className="sm:hidden">Activar</span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            aria-label={isFullscreen ? 'Recolher ecrã inteiro' : 'Maximizar editor em ecrã inteiro'}
            title={isFullscreen ? 'Recolher editor' : 'Maximizar (ecrã inteiro)'}
            className="p-1.5 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={requestClose}
            aria-label="Fechar estúdio n8n"
            title="Fechar editor"
            className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:bg-rose-600/20 hover:border-rose-500/40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {errorBanner && (
        <div className="shrink-0 px-4 py-2 bg-rose-950/80 border-b border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">{errorBanner}</span>
          </div>
          <button type="button" onClick={() => setErrorBanner('')} className="p-1 hover:bg-rose-900 rounded cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Column Non-Overlapping Workspace */}
      <div className="relative flex-1 min-h-0 flex flex-row overflow-hidden">
        {/* Desktop Left Palette Sidebar */}
        {!leftCollapsed ? (
          <div className="hidden lg:flex shrink-0 h-full min-h-0" style={{ width: `${leftWidth}px` }}>
            <WorkflowPaletteSidebar
              tenantPlanTier={tenantPlanTier}
              onCollapse={() => setLeftCollapsed(true)}
              onAddNode={(type, extra, customName) => addNodeAtPosition(type, undefined, extra, customName)}
              webhooks={webhooks}
              plugins={plugins}
              loadingResources={loadingResources}
              onCreateWebhook={handleCreateWebhook}
              onToggleWebhook={handleToggleWebhook}
              onDeleteWebhook={handleDeleteWebhook}
              onCreatePlugin={handleCreatePlugin}
              onTogglePlugin={handleTogglePlugin}
              onDeletePlugin={handleDeletePlugin}
            />
          </div>
        ) : (
          <div className="hidden lg:flex shrink-0 h-full border-r border-slate-800 bg-slate-900 p-1.5 items-start">
            <button
              type="button"
              onClick={() => setLeftCollapsed(false)}
              aria-label="Expandir paleta de recursos"
              title="Expandir paleta de recursos"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Left Splitter */}
        {!leftCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Redimensionar paleta lateral"
            tabIndex={0}
            onPointerDown={(e) => startSplitterDrag('left', e)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setLeftWidth((w) => Math.max(220, w - 16));
              if (e.key === 'ArrowRight') setLeftWidth((w) => Math.min(360, w + 16));
            }}
            className="hidden lg:block w-1.5 shrink-0 bg-slate-900 hover:bg-indigo-500/70 transition-colors cursor-col-resize"
          />
        )}

        {/* Center Canvas */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <WorkflowStudioCanvas
            nodes={workflow.nodes}
            connections={workflow.connections}
            selectedNodeId={selectedNodeId}
            errorsByNodeId={validation.errorsByNodeId}
            tracesByNodeId={tracesByNodeId}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              if (id) setInspectorOpen(true);
            }}
            onNodesPositionOrSelectChange={handleNodesPosOrSelect}
            onConnectPorts={handleConnectPorts}
            onRemoveConnections={handleRemoveConnections}
            onRemoveNodes={handleRemoveNodes}
            onDropCatalogNode={(type, pos, extra) => addNodeAtPosition(type, pos, extra)}
            onQuickRunNode={(nid) => void handleExecuteSingleNode(nid)}
            onQuickDuplicateNode={handleDuplicateNode}
            onQuickToggleDisableNode={handleToggleDisableNode}
            onAutoLayout={handleAutoLayout}
            registerGetCenterFn={(fn) => {
              getCenterRef.current = fn;
            }}
          />
        </div>

        {/* Right Splitter + Docked Inspector (Desktop lg+) */}
        {inspectorOpen && inspectorMode === 'docked' && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Redimensionar inspector de propriedades"
              tabIndex={0}
              onPointerDown={(e) => startSplitterDrag('right', e)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setRightWidth((w) => Math.min(640, w + 16));
                if (e.key === 'ArrowRight') setRightWidth((w) => Math.max(320, w - 16));
              }}
              className="hidden lg:block w-1.5 shrink-0 bg-slate-900 hover:bg-indigo-500/70 transition-colors cursor-col-resize"
            />
            <div className="hidden lg:flex shrink-0 h-full min-h-0" style={{ width: `${rightWidth}px` }}>
              <WorkflowNodeInspector
                node={selectedNode}
                nodeErrors={selectedNode ? validation.errorsByNodeId[selectedNode.id] || [] : []}
                nodeTrace={selectedNode ? tracesByNodeId[selectedNode.id] : undefined}
                latestContextJson={executionResult?.traces?.[executionResult.traces.length - 1]?.output}
                mode="docked"
                onToggleMode={() => {
                  setInspectorMode('floating');
                  try {
                    localStorage.setItem(INSPECTOR_FLOAT_KEY, '1');
                  } catch {}
                }}
                onClose={() => setInspectorOpen(false)}
                onUpdateNode={handleUpdateNode}
                onExecuteSingleNode={(nid) => void handleExecuteSingleNode(nid)}
                runningNodeId={runningNodeId}
                onDuplicateNode={handleDuplicateNode}
                onToggleDisableNode={handleToggleDisableNode}
                onDeleteNode={(nid) => handleRemoveNodes([nid])}
                webhooks={webhooks}
                plugins={plugins}
              />
            </div>
          </>
        )}

        {/* Mobile / Tablet Slide-Over Drawers */}
        {mobileDrawer !== 'none' && (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setMobileDrawer('none');
            }}
            className="lg:hidden absolute inset-0 z-30 bg-slate-950/70 flex justify-between"
          >
            {mobileDrawer === 'palette' ? (
              <div className="w-[86vw] max-w-[330px] h-full min-h-0 shadow-2xl">
                <WorkflowPaletteSidebar
                  tenantPlanTier={tenantPlanTier}
                  onCollapse={() => setMobileDrawer('none')}
                  onAddNode={(type, extra, customName) => addNodeAtPosition(type, undefined, extra, customName)}
                  webhooks={webhooks}
                  plugins={plugins}
                  loadingResources={loadingResources}
                  onCreateWebhook={handleCreateWebhook}
                  onToggleWebhook={handleToggleWebhook}
                  onDeleteWebhook={handleDeleteWebhook}
                  onCreatePlugin={handleCreatePlugin}
                  onTogglePlugin={handleTogglePlugin}
                  onDeletePlugin={handleDeletePlugin}
                />
              </div>
            ) : (
              <div className="ml-auto w-[90vw] max-w-[400px] h-full min-h-0 shadow-2xl">
                <WorkflowNodeInspector
                  node={selectedNode}
                  nodeErrors={selectedNode ? validation.errorsByNodeId[selectedNode.id] || [] : []}
                  nodeTrace={selectedNode ? tracesByNodeId[selectedNode.id] : undefined}
                  latestContextJson={executionResult?.traces?.[executionResult.traces.length - 1]?.output}
                  mode="docked"
                  onToggleMode={() => setInspectorMode('floating')}
                  onClose={() => setMobileDrawer('none')}
                  onUpdateNode={handleUpdateNode}
                  onExecuteSingleNode={(nid) => void handleExecuteSingleNode(nid)}
                  runningNodeId={runningNodeId}
                  onDuplicateNode={handleDuplicateNode}
                  onToggleDisableNode={handleToggleDisableNode}
                  onDeleteNode={(nid) => handleRemoveNodes([nid])}
                  webhooks={webhooks}
                  plugins={plugins}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Floating Inspector Mode */}
      {inspectorOpen && inspectorMode === 'floating' && (
        <WorkflowNodeInspector
          node={selectedNode}
          nodeErrors={selectedNode ? validation.errorsByNodeId[selectedNode.id] || [] : []}
          nodeTrace={selectedNode ? tracesByNodeId[selectedNode.id] : undefined}
          latestContextJson={executionResult?.traces?.[executionResult.traces.length - 1]?.output}
          mode="floating"
          onToggleMode={() => {
            setInspectorMode('docked');
            try {
              localStorage.setItem(INSPECTOR_FLOAT_KEY, '0');
            } catch {}
          }}
          onClose={() => setInspectorOpen(false)}
          onUpdateNode={handleUpdateNode}
          onExecuteSingleNode={(nid) => void handleExecuteSingleNode(nid)}
          runningNodeId={runningNodeId}
          onDuplicateNode={handleDuplicateNode}
          onToggleDisableNode={handleToggleDisableNode}
          onDeleteNode={(nid) => handleRemoveNodes([nid])}
          webhooks={webhooks}
          plugins={plugins}
        />
      )}

      {/* Collapsible Bottom Console */}
      <WorkflowExecutionConsole
        collapsed={consoleCollapsed}
        onToggleCollapse={() => setConsoleCollapsed((c) => !c)}
        activeTab={consoleTab}
        onChangeTab={setConsoleTab}
        testSubject={testSubject}
        onChangeTestSubject={setTestSubject}
        testMessage={testMessage}
        onChangeTestMessage={setTestMessage}
        testTenantId={testTenantId}
        onChangeTestTenantId={setTestTenantId}
        testRole={testRole}
        onChangeTestRole={setTestRole}
        tenantsList={tenantsList}
        executing={executing}
        onExecuteWorkflow={() => void handleExecuteWorkflow()}
        executionResult={executionResult}
        onSelectTraceNode={(nid) => {
          setSelectedNodeId(nid);
          setInspectorOpen(true);
        }}
        webhookUrl={webhookUrl}
        onChangeWebhookUrl={setWebhookUrl}
        onLoadDefaultTemplate={() => {
          const tpl = createDefaultN8nTemplate(agent.nome, config.modelo);
          commitWorkflowChange(() => tpl);
          setSelectedNodeId(tpl.nodes[0]?.id || null);
          notify('Template padrão n8n carregado no editor.', 'info');
        }}
        validation={validation}
        onJumpToNode={(nid) => {
          setSelectedNodeId(nid);
          setInspectorOpen(true);
        }}
        versions={versions}
        loadingVersions={loadingVersions}
        onCreateVersionSnapshot={handleCreateVersionSnapshot}
        onRestoreVersion={handleRestoreVersion}
      />

      {/* Confirm Unsaved Changes Modal */}
      {confirmCloseOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmCloseOpen(false);
          }}
          className="fixed inset-0 z-[170] bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-slate-100 shadow-2xl">
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-white">Existem alterações por guardar</h4>
              <p className="text-xs text-slate-300 leading-relaxed">
                O fluxo visual sofreu alterações desde a última gravação. Deseja guardar um rascunho antes de fechar o editor?
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setConfirmCloseOpen(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Continuar a editar
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmCloseOpen(false);
                  onClose();
                }}
                className="px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 cursor-pointer"
              >
                Descartar e sair
              </button>
              <button
                type="button"
                onClick={async () => {
                  await handleSaveWorkflow(false);
                  setConfirmCloseOpen(false);
                  onClose();
                }}
                className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
              >
                Guardar e sair
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const wrappedStudio = <ReactFlowProvider>{studioTree}</ReactFlowProvider>;

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(wrappedStudio, document.body);
  }

  return wrappedStudio;
};
