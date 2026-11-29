/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Validador determinístico do grafo visual n8n (Frontend + Backend).
 * Verifica:
 *  - Existência de exactamente 1 nó Trigger activo como ponto de entrada
 *  - Presença de pelo menos 1 nó de processamento/acção activo
 *  - Nós órfãos não alcançáveis a partir do gatilho (ignorando notas sticky_note)
 *  - Ciclos dirigidos (DFS de 3 cores)
 *  - Ramos obrigatórios (verdadeiro/falso) no nó if_condition
 *  - Ligações órfãs/pendentes e campos críticos obrigatórios
 */

import type {
  N8nWorkflowDefinition,
  N8nWorkflowNode,
  N8nWorkflowNodeType,
  WorkflowValidationIssue,
  WorkflowValidationResult,
} from '../types';

const TRIGGER_NODE_TYPES = new Set<N8nWorkflowNodeType>([
  'ticket_trigger',
  'webhook_trigger',
  'schedule_trigger',
  'form_trigger',
  'email_trigger',
  'manual_trigger',
]);

export function isWorkflowTriggerNodeType(type: N8nWorkflowNodeType): boolean {
  return TRIGGER_NODE_TYPES.has(type);
}

export function validateWorkflowGraph(workflow?: N8nWorkflowDefinition | null): WorkflowValidationResult {
  const issues: WorkflowValidationIssue[] = [];
  const errorsByNodeId: Record<string, string[]> = {};

  const pushNodeIssue = (
    nodeId: string | undefined,
    code: WorkflowValidationIssue['code'],
    severity: 'error' | 'warning',
    message: string,
    nodeName?: string
  ) => {
    issues.push({
      id: `${code}_${nodeId || 'graph'}_${issues.length + 1}`,
      severity,
      code,
      message,
      nodeId,
      nodeName,
    });
    if (nodeId && severity === 'error') {
      if (!errorsByNodeId[nodeId]) errorsByNodeId[nodeId] = [];
      if (!errorsByNodeId[nodeId].includes(message)) {
        errorsByNodeId[nodeId].push(message);
      }
    }
  };

  if (!workflow || !Array.isArray(workflow.nodes) || workflow.nodes.length === 0) {
    pushNodeIssue(undefined, 'empty_workflow', 'error', 'O fluxo não contém nenhum nó.');
    return {
      valid: false,
      issues,
      errorsByNodeId,
      stats: { activeTriggers: 0, activeActionNodes: 0, orphanCount: 0, hasCycles: false },
    };
  }

  const nodeMap = new Map<string, N8nWorkflowNode>();
  for (const n of workflow.nodes) {
    nodeMap.set(n.id, n);
  }

  const activeExecutableNodes = workflow.nodes.filter((n) => !n.disabled && n.type !== 'sticky_note');
  const activeTriggers = activeExecutableNodes.filter((n) => isWorkflowTriggerNodeType(n.type));
  const activeActionNodes = activeExecutableNodes.filter((n) => !isWorkflowTriggerNodeType(n.type));

  if (activeTriggers.length === 0) {
    pushNodeIssue(
      undefined,
      'missing_trigger',
      'error',
      'Adicione exactamente 1 nó Gatilho activo (ex.: Ticket/Chat Trigger) para iniciar o fluxo.'
    );
  } else if (activeTriggers.length > 1) {
    for (const trg of activeTriggers.slice(1)) {
      pushNodeIssue(
        trg.id,
        'multiple_triggers',
        'error',
        `Apenas 1 nó Gatilho activo é permitido por fluxo (desactive ou remova "${trg.name}").`,
        trg.name
      );
    }
  }

  if (activeActionNodes.length === 0) {
    pushNodeIssue(
      undefined,
      'missing_required_param',
      'error',
      'Adicione pelo menos 1 nó de Acção, Conhecimento ou IA ligado após o gatilho.'
    );
  }

  // Validate connections integrity and build adjacency list for active nodes
  const adj = new Map<string, string[]>();
  for (const n of activeExecutableNodes) {
    adj.set(n.id, []);
  }

  for (const conn of workflow.connections || []) {
    const src = nodeMap.get(conn.sourceNodeId);
    const tgt = nodeMap.get(conn.targetNodeId);
    if (!src || !tgt) {
      pushNodeIssue(
        src?.id || tgt?.id,
        'dangling_connection',
        'error',
        `Ligação inválida (${conn.id}): nó de origem ou destino inexistente.`
      );
      continue;
    }
    if (!src.disabled && !tgt.disabled && src.type !== 'sticky_note' && tgt.type !== 'sticky_note') {
      const list = adj.get(src.id) || [];
      list.push(tgt.id);
      adj.set(src.id, list);
    }
  }

  // Reachability BFS from the primary active trigger(s)
  const reachable = new Set<string>();
  const bfsQueue: string[] = [];
  for (const trg of activeTriggers) {
    reachable.add(trg.id);
    bfsQueue.push(trg.id);
  }
  while (bfsQueue.length > 0) {
    const cur = bfsQueue.shift()!;
    for (const nextId of adj.get(cur) || []) {
      if (!reachable.has(nextId)) {
        reachable.add(nextId);
        bfsQueue.push(nextId);
      }
    }
  }

  let orphanCount = 0;
  for (const node of activeExecutableNodes) {
    if (!isWorkflowTriggerNodeType(node.type) && !reachable.has(node.id)) {
      orphanCount += 1;
      pushNodeIssue(
        node.id,
        'orphan_node',
        'error',
        `Nó órfão "${node.name}": não está ligado a partir do nó Gatilho.`,
        node.name
      );
    }
  }

  // 3-color DFS cycle detection across active nodes
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const cycleNodeIds = new Set<string>();
  const stack: string[] = [];

  const dfs = (u: string) => {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) {
        const startIdx = stack.indexOf(v);
        const loopSlice = startIdx >= 0 ? stack.slice(startIdx) : [u, v];
        for (const cyId of loopSlice) cycleNodeIds.add(cyId);
      } else if (c === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const node of activeExecutableNodes) {
    if ((color.get(node.id) || 0) === 0) {
      dfs(node.id);
    }
  }

  const hasCycles = cycleNodeIds.size > 0;
  for (const cyId of cycleNodeIds) {
    const cyNode = nodeMap.get(cyId);
    pushNodeIssue(
      cyId,
      'cycle_detected',
      'error',
      `Ciclo detectado no nó "${cyNode?.name || cyId}": ligações circulares não são permitidas.`,
      cyNode?.name
    );
  }

  // Node-specific rules (e.g., if_condition both true/false branches, required params)
  for (const node of activeExecutableNodes) {
    if (node.type === 'if_condition') {
      const outgoing = (workflow.connections || []).filter((c) => {
        if (c.sourceNodeId !== node.id) return false;
        const tgt = nodeMap.get(c.targetNodeId);
        return Boolean(tgt && !tgt.disabled && tgt.type !== 'sticky_note');
      });
      const hasTrue = outgoing.some((c) => c.sourceOutput === 'true');
      const hasFalse = outgoing.some((c) => c.sourceOutput === 'false');
      if (!hasTrue || !hasFalse) {
        const missing = !hasTrue && !hasFalse ? 'Verdadeiro e Falso' : !hasTrue ? 'Verdadeiro' : 'Falso';
        pushNodeIssue(
          node.id,
          'if_branch_incomplete',
          'error',
          `O nó "${node.name}" precisa dos dois ramos ligados (em falta: ${missing}).`,
          node.name
        );
      }
    }

    if (node.type === 'http_request' && !String(node.parameters?.url || '').trim()) {
      pushNodeIssue(
        node.id,
        'missing_required_param',
        'error',
        `O nó HTTP Request "${node.name}" requer um URL HTTPS configurado.`,
        node.name
      );
    }

    if (node.type === 'send_email' && !String(node.parameters?.to || '').trim()) {
      pushNodeIssue(
        node.id,
        'missing_required_param',
        'error',
        `O nó Enviar E-mail "${node.name}" requer um destinatário configurado.`,
        node.name
      );
    }
  }

  return {
    valid: issues.every((i) => i.severity !== 'error'),
    issues,
    errorsByNodeId,
    stats: {
      activeTriggers: activeTriggers.length,
      activeActionNodes: activeActionNodes.length,
      orphanCount,
      hasCycles,
    },
  };
}
