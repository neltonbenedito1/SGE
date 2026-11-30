/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Motor de Execução Server-Side de Automações Visuais n8n (Integrado no SGE)
 * - Executa grafos de nós (Triggers, FAQ KB, AI Agent, IF, Switch, Edit Fields, Code JS sandboxed, Filter, Merge, Wait, HTTP Request anti-SSRF, Send Email, Update Ticket, Escalate, Respond)
 * - Suporta interpolação {{$json.campo}}, retries por nó, continueOnFail, e rastreamento detalhado por nó
 */

import crypto from 'crypto';
import vm from 'vm';
import type {
  N8nNodeExecutionTrace,
  N8nWorkflowDefinition,
  N8nWorkflowExecutionResult,
  N8nWorkflowNode,
  N8nWorkflowNodeType,
  SupportAgent,
  SupportAiAgentConfig,
  SupportAiFaqReference,
} from '../../src/types';

export interface StructuredAiReplyPayload {
  resposta: string;
  confianca: number;
  escalonar_humano: boolean;
  motivo_escalonamento?: string;
  artigos_referenciados?: string[];
}

export interface WorkflowRuntimeCallbacks {
  retrieveFaq: (queryText: string) => Promise<{
    references: SupportAiFaqReference[];
    snippets: Array<{ id: string; titulo: string; categoria: string; texto: string }>;
  }>;
  invokeAi: (opts: {
    modelOverride?: string;
    systemPromptOverride?: string;
    subject: string;
    conversationText: string;
    faqSnippets: Array<{ id: string; titulo: string; categoria: string; texto: string }>;
  }) => Promise<StructuredAiReplyPayload>;
  assertSafeUrl: (url?: string) => string;
  sendEmail?: (opts: { to: string; subject: string; body: string }) => Promise<{ dispatched: boolean; channel: string }>;
}

const TRIGGER_TYPES = new Set<N8nWorkflowNodeType>([
  'webhook_trigger',
  'ticket_trigger',
  'schedule_trigger',
  'form_trigger',
  'email_trigger',
  'manual_trigger',
]);

export function isN8nTriggerNodeType(type: N8nWorkflowNodeType): boolean {
  return TRIGGER_TYPES.has(type);
}

/**
 * Um fluxo visual n8n é considerado configurado para activação quando possui
 * pelo menos 1 nó Trigger activo e pelo menos 1 nó de processamento/acção activo (excluindo notas).
 */
export function isN8nWorkflowConfigured(workflow?: N8nWorkflowDefinition | null): boolean {
  if (!workflow || !Array.isArray(workflow.nodes) || workflow.nodes.length === 0) {
    return false;
  }
  const activeNodes = workflow.nodes.filter((n) => !n.disabled && n.type !== 'sticky_note');
  const hasTrigger = activeNodes.some((n) => isN8nTriggerNodeType(n.type));
  const hasAction = activeNodes.some((n) => !isN8nTriggerNodeType(n.type));
  return hasTrigger && hasAction;
}

function getByDotPath(obj: Record<string, any>, pathStr: string): any {
  const cleanPath = pathStr.replace(/^\$json\./, '').replace(/^json\./, '').trim();
  if (!cleanPath) return obj;
  const parts = cleanPath.split('.').filter(Boolean);
  let cur: any = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function interpolateWorkflowTemplate(template: any, ctx: Record<string, any>): any {
  if (typeof template !== 'string') return template;
  // Exact single expression preserves primitive/object types when used standalone
  const exactMatch = template.match(/^\{\{\s*([^}]+)\s*\}\}$/);
  if (exactMatch) {
    const val = getByDotPath(ctx, exactMatch[1]);
    return val !== undefined ? val : '';
  }
  return template.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, expr) => {
    const val = getByDotPath(ctx, String(expr));
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') {
      try {
        return JSON.stringify(val);
      } catch {
        return String(val);
      }
    }
    return String(val);
  });
}

function evaluateCondition(params: {
  leftRaw: any;
  operator: string;
  rightRaw: any;
  ctx: Record<string, any>;
}): boolean {
  const leftVal = interpolateWorkflowTemplate(String(params.leftRaw ?? ''), params.ctx);
  const rightVal = interpolateWorkflowTemplate(String(params.rightRaw ?? ''), params.ctx);
  const leftStr = String(leftVal ?? '').trim();
  const rightStr = String(rightVal ?? '').trim();

  switch (params.operator || 'contains') {
    case 'equals':
    case 'equal':
      return leftStr.toLowerCase() === rightStr.toLowerCase();
    case 'not_equals':
    case 'notEqual':
      return leftStr.toLowerCase() !== rightStr.toLowerCase();
    case 'contains':
      return leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'not_contains':
      return !leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'starts_with':
      return leftStr.toLowerCase().startsWith(rightStr.toLowerCase());
    case 'is_empty':
      return leftStr.length === 0;
    case 'is_not_empty':
      return leftStr.length > 0;
    case 'gt':
      return Number(leftVal) > Number(rightVal);
    case 'gte':
      return Number(leftVal) >= Number(rightVal);
    case 'lt':
      return Number(leftVal) < Number(rightVal);
    case 'lte':
      return Number(leftVal) <= Number(rightVal);
    case 'regex':
      try {
        const re = new RegExp(rightStr.slice(0, 120), 'i');
        return re.test(leftStr);
      } catch {
        return false;
      }
    default:
      return leftStr.toLowerCase().includes(rightStr.toLowerCase());
  }
}

export async function executeN8nWorkflowGraph(params: {
  workflow: N8nWorkflowDefinition;
  agent: SupportAgent;
  config: SupportAiAgentConfig;
  triggerInput: {
    sandbox: boolean;
    assunto: string;
    mensagem: string;
    tenant_id: string;
    role: string;
    ticket_id?: string;
    codigo?: string;
    conversa?: string;
    artigos_faq?: Array<{ id: string; titulo: string; categoria: string; texto: string }>;
  };
  callbacks: WorkflowRuntimeCallbacks;
}): Promise<N8nWorkflowExecutionResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const executionId = `exec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const { workflow, agent, config, triggerInput, callbacks } = params;

  const nodeMap = new Map<string, N8nWorkflowNode>();
  for (const n of workflow.nodes) {
    nodeMap.set(n.id, n);
  }

  const startNode =
    workflow.nodes.find((n) => !n.disabled && isN8nTriggerNodeType(n.type)) ||
    workflow.nodes.find((n) => !n.disabled);

  if (!startNode) {
    return {
      executionId,
      workflowName: workflow.name || agent.nome,
      status: 'error',
      startedAt,
      durationMs: Date.now() - startedMs,
      traces: [],
      error: 'O fluxo n8n não possui nenhum nó activo para iniciar a execução.',
    };
  }

  const initialData: Record<string, any> = {
    sandbox: triggerInput.sandbox,
    agent_id: agent.id,
    agent_nome: agent.nome,
    tenant_id: triggerInput.tenant_id || 'global',
    role: triggerInput.role || 'tenant_admin',
    ticket_id: triggerInput.ticket_id || null,
    codigo: triggerInput.codigo || null,
    assunto: triggerInput.assunto || '',
    mensagem: triggerInput.mensagem || '',
    conversa: triggerInput.conversa || `[Utilizador]: ${triggerInput.mensagem}`,
    artigos_faq: Array.isArray(triggerInput.artigos_faq) ? triggerInput.artigos_faq : [],
    faq_references: [],
    escalonar_humano: false,
    confianca: 0.85,
    resposta: '',
    motivo_escalonamento: '',
    artigos_referenciados: [] as string[],
  };

  const traces: N8nNodeExecutionTrace[] = [];
  const queue: Array<{ nodeId: string; data: Record<string, any> }> = [{ nodeId: startNode.id, data: initialData }];

  let steps = 0;
  const maxSteps = 80;
  let finalReply: N8nWorkflowExecutionResult['finalReply'] | undefined;
  const accumulatedFaqRefs: SupportAiFaqReference[] = [];

  const getNextConnections = (nodeId: string, preferredOutput?: string) => {
    const allFromNode = workflow.connections.filter((c) => c.sourceNodeId === nodeId);
    if (!preferredOutput) return allFromNode;
    const exact = allFromNode.filter((c) => c.sourceOutput === preferredOutput);
    if (exact.length > 0) return exact;
    if (preferredOutput === 'true' || preferredOutput === 'fallback') {
      return allFromNode.filter((c) => c.sourceOutput === 'main');
    }
    return [];
  };

  while (queue.length > 0 && steps < maxSteps) {
    steps += 1;
    const current = queue.shift()!;
    const node = nodeMap.get(current.nodeId);
    if (!node) continue;

    const nodeStartMs = Date.now();
    const nodeStartedAt = new Date(nodeStartMs).toISOString();

    if (node.disabled) {
      traces.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        status: 'skipped',
        startedAt: nodeStartedAt,
        durationMs: 0,
        input: current.data,
        output: current.data,
      });
      for (const edge of getNextConnections(node.id, 'main')) {
        queue.push({ nodeId: edge.targetNodeId, data: structuredClone(current.data) });
      }
      continue;
    }

    const runSingleAttempt = async (): Promise<{
      output: Record<string, any>;
      branch?: string;
      haltBranch?: boolean;
      captureReply?: boolean;
    }> => {
      const data = structuredClone(current.data);
      const p = node.parameters || {};

      switch (node.type) {
        case 'webhook_trigger':
        case 'ticket_trigger':
        case 'schedule_trigger':
        case 'form_trigger':
        case 'email_trigger':
        case 'manual_trigger': {
          return {
            output: {
              ...data,
              trigger_type: node.type,
              triggered_at: new Date().toISOString(),
            },
            branch: 'main',
          };
        }

        case 'sticky_note': {
          return {
            output: data,
            branch: 'main',
            haltBranch: true,
          };
        }

        case 'faq_search': {
          const queryRaw = String(p.query || '{{$json.assunto}} {{$json.mensagem}}');
          const queryResolved = String(interpolateWorkflowTemplate(queryRaw, data)).trim() || data.mensagem;
          const limit = Math.max(1, Math.min(10, Number(p.limit ?? 5)));
          const kb = await callbacks.retrieveFaq(queryResolved);
          const refs = kb.references.slice(0, limit);
          const snippets = kb.snippets.slice(0, limit);
          for (const r of refs) {
            if (!accumulatedFaqRefs.some((x) => x.id === r.id)) {
              accumulatedFaqRefs.push(r);
            }
          }
          return {
            output: {
              ...data,
              artigos_faq: snippets,
              faq_references: refs,
              faq_count: snippets.length,
              artigos_referenciados: refs.map((r) => r.titulo),
            },
            branch: 'main',
          };
        }

        case 'ai_agent': {
          const modelOverride = typeof p.modelo === 'string' && p.modelo.trim() ? p.modelo.trim() : undefined;
          const customPrompt =
            typeof p.prompt_sistema === 'string' && p.prompt_sistema.trim() ? p.prompt_sistema.trim() : undefined;
          const userPromptExpr =
            typeof p.mensagem_usuario === 'string' && p.mensagem_usuario.trim()
              ? String(interpolateWorkflowTemplate(p.mensagem_usuario, data))
              : data.conversa || `[Utilizador]: ${data.mensagem}`;

          const reply = await callbacks.invokeAi({
            modelOverride,
            systemPromptOverride: customPrompt,
            subject: String(data.assunto || 'Atendimento SGE'),
            conversationText: userPromptExpr,
            faqSnippets: Array.isArray(data.artigos_faq) ? data.artigos_faq : [],
          });

          const emptyReply = !String(reply.resposta || '').trim();
          const escalonar = Boolean(reply.escalonar_humano) || emptyReply;
          const motivo =
            String(reply.motivo_escalonamento || '').trim() ||
            (emptyReply ? 'O agente de IA não conseguiu gerar uma resposta automática conclusiva.' : '');

          return {
            output: {
              ...data,
              resposta: String(reply.resposta || '').trim(),
              confianca: emptyReply ? 0 : reply.confianca,
              escalonar_humano: escalonar,
              motivo_escalonamento: motivo,
              artigos_referenciados:
                reply.artigos_referenciados && reply.artigos_referenciados.length > 0
                  ? reply.artigos_referenciados
                  : data.artigos_referenciados || [],
            },
            branch: 'main',
            captureReply: true,
          };
        }

        case 'text_classifier': {
          const textTarget = String(
            interpolateWorkflowTemplate(String(p.inputField || '{{$json.mensagem}}'), data)
          ).toLowerCase();
          const categories: Array<{ label: string; keywords: string }> = Array.isArray(p.categories)
            ? p.categories
            : [
                { label: 'financeiro', keywords: 'propina, pagamento, recibo, factura, taxa' },
                { label: 'academico', keywords: 'nota, pauta, matrícula, turma, exame' },
                { label: 'suporte_tecnico', keywords: 'erro, acesso, senha, login, sistema' },
              ];
          let matchedCategory = 'geral';
          for (const cat of categories) {
            const kws = String(cat.keywords || '')
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean);
            if (kws.some((kw) => textTarget.includes(kw))) {
              matchedCategory = cat.label || 'geral';
              break;
            }
          }
          return {
            output: {
              ...data,
              classificacao: matchedCategory,
            },
            branch: 'main',
          };
        }

        case 'if_condition': {
          const matched = evaluateCondition({
            leftRaw: p.leftValue ?? '{{$json.mensagem}}',
            operator: p.operator ?? 'contains',
            rightRaw: p.rightValue ?? '',
            ctx: data,
          });
          return {
            output: { ...data, _conditionResult: matched },
            branch: matched ? 'true' : 'false',
          };
        }

        case 'switch_router': {
          const rules: Array<{ leftValue?: string; operator?: string; rightValue?: string }> = Array.isArray(p.rules)
            ? p.rules
            : [];
          let matchedBranch = 'fallback';
          for (let idx = 0; idx < rules.length; idx++) {
            const r = rules[idx];
            const ok = evaluateCondition({
              leftRaw: r.leftValue ?? '{{$json.classificacao}}',
              operator: r.operator ?? 'equals',
              rightRaw: r.rightValue ?? '',
              ctx: data,
            });
            if (ok) {
              matchedBranch = `case_${idx}`;
              break;
            }
          }
          return {
            output: { ...data, _switchBranch: matchedBranch },
            branch: matchedBranch,
          };
        }

        case 'filter_items': {
          const matched = evaluateCondition({
            leftRaw: p.leftValue ?? '{{$json.confianca}}',
            operator: p.operator ?? 'gte',
            rightRaw: p.rightValue ?? '0.5',
            ctx: data,
          });
          return {
            output: { ...data, _filterPassed: matched },
            branch: 'main',
            haltBranch: !matched,
          };
        }

        case 'merge_nodes': {
          return {
            output: { ...data, _mergedAt: new Date().toISOString() },
            branch: 'main',
          };
        }

        case 'wait_delay': {
          const requestedMs = Math.max(0, Math.min(2000, Number(p.delayMs ?? 250)));
          if (requestedMs > 0) {
            await new Promise((r) => setTimeout(r, requestedMs));
          }
          return {
            output: { ...data, _waitedMs: requestedMs },
            branch: 'main',
          };
        }

        case 'edit_fields': {
          const assignments: Array<{ name: string; value: string }> = Array.isArray(p.assignments)
            ? p.assignments
            : [];
          const next = { ...data };
          for (const item of assignments) {
            const k = String(item?.name || '').trim();
            if (!k) continue;
            next[k] = interpolateWorkflowTemplate(String(item.value ?? ''), data);
          }
          return {
            output: next,
            branch: 'main',
          };
        }

        case 'code_js': {
          const code = String(p.jsCode || 'return $json;').trim();
          const sandboxJson = structuredClone(data);
          const ctxObj = {
            $json: sandboxJson,
            $input: { item: { json: sandboxJson } },
            JSON,
            Math,
            String,
            Number,
            Boolean,
            Array,
            Object,
            Date,
          };
          const context = vm.createContext(ctxObj);
          const wrapped = `(function() { "use strict"; ${code}\n })()`;
          const rawOut = vm.runInContext(wrapped, context, { timeout: 250 });
          const nextData =
            rawOut && typeof rawOut === 'object' && !Array.isArray(rawOut)
              ? { ...data, ...rawOut }
              : { ...data, ...ctxObj.$json };
          return {
            output: nextData,
            branch: 'main',
          };
        }

        case 'http_request': {
          const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(p.method || 'POST').toUpperCase())
            ? String(p.method || 'POST').toUpperCase()
            : 'POST';
          const resolvedUrl = String(interpolateWorkflowTemplate(String(p.url || ''), data)).trim();
          const safeUrl = callbacks.assertSafeUrl(resolvedUrl);
          if (!safeUrl) {
            throw new Error('O nó HTTP Request requer um URL HTTPS público válido.');
          }
          const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
          if (p.headersJson && typeof p.headersJson === 'string') {
            try {
              const parsedH = JSON.parse(String(interpolateWorkflowTemplate(p.headersJson, data)));
              for (const [hk, hv] of Object.entries(parsedH)) {
                if (typeof hv === 'string') reqHeaders[hk] = hv;
              }
            } catch {}
          }
          let bodyStr: string | undefined;
          if (method !== 'GET' && method !== 'HEAD') {
            if (p.bodyJson && typeof p.bodyJson === 'string' && p.bodyJson.trim()) {
              bodyStr = String(interpolateWorkflowTemplate(p.bodyJson, data));
            } else {
              bodyStr = JSON.stringify({
                agent_id: agent.id,
                ticket_id: data.ticket_id,
                assunto: data.assunto,
                mensagem: data.mensagem,
                tenant_id: data.tenant_id,
              });
            }
          }
          const resp = await fetch(safeUrl, {
            method,
            headers: reqHeaders,
            body: bodyStr,
            signal: AbortSignal.timeout(10_000),
          });
          const respText = await resp.text().catch(() => '');
          let respJson: any = null;
          try {
            respJson = JSON.parse(respText);
          } catch {}
          return {
            output: {
              ...data,
              http_status: resp.status,
              http_ok: resp.ok,
              http_response: respJson ?? respText.slice(0, 2000),
              ...(respJson && typeof respJson === 'object' && respJson.resposta
                ? {
                    resposta: String(respJson.resposta),
                    confianca: Number(respJson.confianca ?? data.confianca ?? 0.85),
                  }
                : {}),
            },
            branch: 'main',
          };
        }

        case 'send_email': {
          const to = String(interpolateWorkflowTemplate(String(p.to || ''), data)).trim();
          const subject = String(interpolateWorkflowTemplate(String(p.subject || '{{$json.assunto}}'), data)).trim();
          const body = String(
            interpolateWorkflowTemplate(String(p.body || '{{$json.resposta}}'), data)
          ).trim();
          if (!to) {
            throw new Error('O nó Enviar E-mail requer um endereço de destinatário.');
          }
          if (data.sandbox || !callbacks.sendEmail) {
            return {
              output: {
                ...data,
                email_status: { dispatched: false, sandbox: true, to, subject },
              },
              branch: 'main',
            };
          }
          const sent = await callbacks.sendEmail({ to, subject, body });
          return {
            output: { ...data, email_status: sent },
            branch: 'main',
          };
        }

        case 'update_ticket': {
          const targetPriority = p.prioridade ? String(p.prioridade) : undefined;
          const internalNote = p.nota_interna
            ? String(interpolateWorkflowTemplate(String(p.nota_interna), data)).trim()
            : undefined;
          return {
            output: {
              ...data,
              ticket_update_applied: {
                sandbox: Boolean(data.sandbox),
                prioridade: targetPriority,
                nota_interna: internalNote,
              },
            },
            branch: 'main',
          };
        }

        case 'escalate_human': {
          const reason =
            String(interpolateWorkflowTemplate(String(p.motivo || 'Escalonamento definido pelo fluxo n8n.'), data)).trim() ||
            'Escalonamento definido pelo fluxo n8n.';
          const replyText =
            String(
              interpolateWorkflowTemplate(
                String(
                  p.mensagem_cliente ||
                    'A sua solicitação foi encaminhada para um especialista da nossa equipa de atendimento.'
                ),
                data
              )
            ).trim();
          return {
            output: {
              ...data,
              resposta: replyText,
              confianca: Number(data.confianca ?? 0),
              escalonar_humano: true,
              motivo_escalonamento: reason,
            },
            branch: 'main',
            captureReply: true,
          };
        }

        case 'respond_user': {
          const replyText =
            String(interpolateWorkflowTemplate(String(p.responseTemplate || '{{$json.resposta}}'), data)).trim() ||
            String(data.resposta || '').trim();
          const missingReply = !replyText;
          const conf =
            p.confidenceOverride !== undefined && p.confidenceOverride !== ''
              ? Math.max(0, Math.min(1, Number(p.confidenceOverride)))
              : Math.max(0, Math.min(1, Number(data.confianca ?? (missingReply ? 0 : 0.85))));
          const escalonar = Boolean(data.escalonar_humano) || missingReply;
          const motivo =
            String(data.motivo_escalonamento || '').trim() ||
            (missingReply ? 'O fluxo automático não obteve resposta conclusiva para este pedido.' : '');
          return {
            output: {
              ...data,
              resposta: replyText,
              confianca: missingReply ? 0 : conf,
              escalonar_humano: escalonar,
              ...(motivo ? { motivo_escalonamento: motivo } : {}),
            },
            branch: 'main',
            captureReply: true,
          };
        }

        case 'kb_search':
        case 'vector_search': {
          const queryRaw = String(p.query || '{{$json.assunto}} {{$json.mensagem}}');
          const queryResolved = String(interpolateWorkflowTemplate(queryRaw, data)).trim() || data.mensagem;
          const limit = Math.max(1, Math.min(10, Number(p.limit ?? p.topK ?? 5)));
          const kb = await callbacks.retrieveFaq(queryResolved);
          const refs = kb.references.slice(0, limit);
          const snippets = kb.snippets.slice(0, limit);
          for (const r of refs) {
            if (!accumulatedFaqRefs.some((x) => x.id === r.id)) {
              accumulatedFaqRefs.push(r);
            }
          }
          return {
            output: {
              ...data,
              artigos_faq: snippets,
              faq_references: refs,
              faq_count: snippets.length,
              search_mode: node.type,
              artigos_referenciados: refs.map((r) => r.titulo),
            },
            branch: 'main',
          };
        }

        case 'gemini_llm': {
          const modelOverride =
            typeof p.modelo === 'string' && p.modelo.trim() ? p.modelo.trim() : 'gemini-4-hydrogen';
          const customPrompt =
            typeof p.prompt_sistema === 'string' && p.prompt_sistema.trim() ? p.prompt_sistema.trim() : undefined;
          const userPromptExpr =
            typeof p.mensagem_usuario === 'string' && p.mensagem_usuario.trim()
              ? String(interpolateWorkflowTemplate(p.mensagem_usuario, data))
              : data.conversa || `[Utilizador]: ${data.mensagem}`;

          const reply = await callbacks.invokeAi({
            modelOverride,
            systemPromptOverride: customPrompt,
            subject: String(data.assunto || 'Atendimento SGE'),
            conversationText: userPromptExpr,
            faqSnippets: Array.isArray(data.artigos_faq) ? data.artigos_faq : [],
          });

          const emptyReply = !String(reply.resposta || '').trim();
          const escalonar = Boolean(reply.escalonar_humano) || emptyReply;
          const motivo =
            String(reply.motivo_escalonamento || '').trim() ||
            (emptyReply ? 'O modelo de linguagem não produziu resposta conclusiva.' : '');

          return {
            output: {
              ...data,
              llm_model: modelOverride,
              resposta: String(reply.resposta || '').trim(),
              confianca: emptyReply ? 0 : reply.confianca,
              escalonar_humano: escalonar,
              motivo_escalonamento: motivo,
              artigos_referenciados:
                reply.artigos_referenciados && reply.artigos_referenciados.length > 0
                  ? reply.artigos_referenciados
                  : data.artigos_referenciados || [],
            },
            branch: 'main',
            captureReply: true,
          };
        }

        case 'conversation_memory': {
          const windowSize = Math.max(1, Math.min(30, Number(p.windowSize ?? 8)));
          const sessionKey = String(interpolateWorkflowTemplate(String(p.sessionKey || '{{$json.ticket_id}}'), data));
          const lines = String(data.conversa || `[Utilizador]: ${data.mensagem}`)
            .split('\n')
            .filter(Boolean)
            .slice(-windowSize);
          return {
            output: {
              ...data,
              memory_session_key: sessionKey,
              memory_turns: lines,
              conversa: lines.join('\n'),
            },
            branch: 'main',
          };
        }

        case 'info_extractor': {
          const sourceText = String(interpolateWorkflowTemplate(String(p.inputField || '{{$json.mensagem}}'), data));
          const requestedFields = String(p.fields || 'codigo_estudante, telefone, email')
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean);
          const extracted: Record<string, string | null> = {};
          for (const field of requestedFields) {
            if (/email/i.test(field)) {
              const m = sourceText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
              extracted[field] = m ? m[0] : null;
            } else if (/tel|phone|whats|cel/i.test(field)) {
              const m = sourceText.match(/(?:\+?258[\s-]?)?8[2-7]\d{7}/);
              extracted[field] = m ? m[0] : null;
            } else if (/nuit|cod|num|id|bi/i.test(field)) {
              const m = sourceText.match(/\b[A-Z0-9]{4,14}\b/i);
              extracted[field] = m ? m[0] : null;
            } else {
              extracted[field] = null;
            }
          }
          return {
            output: {
              ...data,
              extracted_info: extracted,
              ...extracted,
            },
            branch: 'main',
          };
        }

        case 'summarizer': {
          const rawText = String(interpolateWorkflowTemplate(String(p.inputField || '{{$json.conversa}}'), data)).trim();
          const maxSentences = Math.max(1, Math.min(10, Number(p.maxSentences ?? 3)));
          const parts = rawText
            .split(/(?<=[.!?])\s+|\n+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const summary = parts.slice(0, maxSentences).join(' ');
          return {
            output: {
              ...data,
              resumo: summary || rawText.slice(0, 280),
            },
            branch: 'main',
          };
        }

        case 'loop_items': {
          const rawItems = interpolateWorkflowTemplate(p.itemsField ?? '{{$json.artigos_faq}}', data);
          const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];
          const maxIter = Math.max(1, Math.min(25, Number(p.maxIterations ?? 10)));
          const bounded = list.slice(0, maxIter);
          return {
            output: {
              ...data,
              loop_items_count: bounded.length,
              loop_first_item: bounded[0] ?? null,
              loop_items: bounded,
            },
            branch: bounded.length > 0 ? 'item' : 'done',
          };
        }

        case 'create_ticket': {
          const assunto = String(interpolateWorkflowTemplate(String(p.assunto || '{{$json.assunto}}'), data)).trim();
          const prioridade = String(p.prioridade || 'normal');
          const categoria = String(p.categoria || 'Geral');
          return {
            output: {
              ...data,
              created_ticket_preview: {
                sandbox: Boolean(data.sandbox),
                assunto: assunto || 'Pedido gerado pelo fluxo n8n',
                prioridade,
                categoria,
                tenant_id: data.tenant_id,
              },
            },
            branch: 'main',
          };
        }

        case 'send_notification': {
          const targetRole = String(p.targetRole || 'super_admin');
          const title = String(interpolateWorkflowTemplate(String(p.title || 'Alerta de Automação'), data)).trim();
          const message = String(interpolateWorkflowTemplate(String(p.message || '{{$json.assunto}}'), data)).trim();
          return {
            output: {
              ...data,
              notification_status: {
                dispatched: !data.sandbox,
                sandbox: Boolean(data.sandbox),
                targetRole,
                title,
                message,
              },
            },
            branch: 'main',
          };
        }

        case 'send_whatsapp_sms': {
          const channel = p.channel === 'sms' ? 'sms' : 'whatsapp';
          const to = String(interpolateWorkflowTemplate(String(p.to || ''), data)).trim();
          const message = String(interpolateWorkflowTemplate(String(p.message || '{{$json.resposta}}'), data)).trim();
          return {
            output: {
              ...data,
              messaging_status: {
                channel,
                to: to || '(sem número)',
                preview: message.slice(0, 160),
                sandbox: Boolean(data.sandbox),
              },
            },
            branch: 'main',
          };
        }

        case 'webhook_io': {
          const direction = p.direction === 'entrada' ? 'entrada' : 'saida';
          const targetUrl = String(interpolateWorkflowTemplate(String(p.url || ''), data)).trim();
          if (direction === 'saida' && targetUrl) {
            const safeUrl = callbacks.assertSafeUrl(targetUrl);
            if (!safeUrl) {
              throw new Error('O nó Webhooks requer um URL HTTPS público válido para saída.');
            }
            if (!data.sandbox) {
              await fetch(safeUrl, {
                method: String(p.method || 'POST').toUpperCase(),
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  agent_id: agent.id,
                  tenant_id: data.tenant_id,
                  ticket_id: data.ticket_id,
                  assunto: data.assunto,
                  mensagem: data.mensagem,
                }),
                signal: AbortSignal.timeout(8_000),
              });
            }
          }
          return {
            output: {
              ...data,
              webhook_io_result: {
                direction,
                webhookId: p.webhookId || null,
                url: targetUrl || null,
                sandbox: Boolean(data.sandbox),
              },
            },
            branch: 'main',
          };
        }

        case 'plugin_extension': {
          const pluginId = String(p.pluginId || '').trim();
          const action = String(p.action || 'sync').trim();
          return {
            output: {
              ...data,
              plugin_result: {
                pluginId: pluginId || 'default',
                action,
                executed: true,
                sandbox: Boolean(data.sandbox),
              },
            },
            branch: 'main',
          };
        }

        case 'google_sheets': {
          const sheetName = String(p.sheetName || 'Atendimentos');
          const operation = String(p.operation || 'append');
          return {
            output: {
              ...data,
              google_sheets_result: {
                spreadsheetId: p.spreadsheetId || '(não definido)',
                sheetName,
                operation,
                rowPreview: { assunto: data.assunto, tenant_id: data.tenant_id },
                sandbox: Boolean(data.sandbox),
              },
            },
            branch: 'main',
          };
        }

        case 'external_n8n': {
          const extUrl = String(interpolateWorkflowTemplate(String(p.url || ''), data)).trim();
          if (extUrl) {
            const safeUrl = callbacks.assertSafeUrl(extUrl);
            if (!safeUrl) {
              throw new Error('O nó n8n Externo requer um URL HTTPS público válido.');
            }
            if (!data.sandbox) {
              await fetch(safeUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  workflowId: p.workflowId || undefined,
                  agent_id: agent.id,
                  tenant_id: data.tenant_id,
                  payload: { assunto: data.assunto, mensagem: data.mensagem },
                }),
                signal: AbortSignal.timeout(10_000),
              });
            }
          }
          return {
            output: {
              ...data,
              external_n8n_result: {
                url: extUrl || null,
                workflowId: p.workflowId || null,
                sandbox: Boolean(data.sandbox),
              },
            },
            branch: 'main',
          };
        }

        case 'format_date': {
          const rawInput = String(interpolateWorkflowTemplate(String(p.inputDate || '{{$json.triggered_at}}'), data)).trim();
          const d = rawInput ? new Date(rawInput) : new Date();
          const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
          const outputField = String(p.outputField || 'data_formatada').trim() || 'data_formatada';
          const timezone = String(p.timezone || 'Africa/Maputo');
          const formatted = new Intl.DateTimeFormat('pt-MZ', {
            timeZone: timezone,
            dateStyle: 'short',
            timeStyle: 'short',
          }).format(validDate);
          return {
            output: {
              ...data,
              [outputField]: formatted,
            },
            branch: 'main',
          };
        }

        default:
          return { output: data, branch: 'main' };
      }
    };

    const maxAttempts = node.retryOnFail ? Math.max(1, Math.min(5, Number(node.maxTries || 2))) : 1;
    const nodeTimeoutMs = node.timeoutMs ? Math.max(100, Math.min(60000, Number(node.timeoutMs))) : 25000;
    let attempt = 0;
    let succeeded = false;
    let lastError = '';
    let resultData: {
      output: Record<string, any>;
      branch?: string;
      haltBranch?: boolean;
      captureReply?: boolean;
    } | null = null;

    while (attempt < maxAttempts && !succeeded) {
      attempt += 1;
      try {
        let timerHandle: ReturnType<typeof setTimeout> | undefined;
        try {
          resultData = await Promise.race([
            runSingleAttempt(),
            new Promise<never>((_resolve, reject) => {
              timerHandle = setTimeout(() => {
                reject(new Error(`Timeout de ${nodeTimeoutMs}ms excedido no nó "${node.name}".`));
              }, nodeTimeoutMs);
            }),
          ]);
          succeeded = true;
        } finally {
          if (timerHandle) clearTimeout(timerHandle);
        }
      } catch (err: any) {
        lastError = err?.message || 'Erro desconhecido ao executar nó.';
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    }

    if (!succeeded || !resultData) {
      traces.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        status: 'error',
        startedAt: nodeStartedAt,
        durationMs: Date.now() - nodeStartMs,
        input: current.data,
        error: lastError,
      });

      if (!node.continueOnFail) {
        return {
          executionId,
          workflowName: workflow.name || agent.nome,
          status: 'error',
          startedAt,
          durationMs: Date.now() - startedMs,
          traces,
          error: `Falha no nó "${node.name}": ${lastError}`,
        };
      }

      // continueOnFail propagates input with _nodeError attached
      const fallbackData = { ...current.data, _nodeError: lastError };
      for (const edge of getNextConnections(node.id, 'main')) {
        queue.push({ nodeId: edge.targetNodeId, data: fallbackData });
      }
      continue;
    }

    traces.push({
      nodeId: node.id,
      nodeName: node.name,
      nodeType: node.type,
      status: 'success',
      startedAt: nodeStartedAt,
      durationMs: Date.now() - nodeStartMs,
      branchTaken: resultData.branch,
      input: current.data,
      output: resultData.output,
    });

    if (resultData.captureReply) {
      const capturedText = String(resultData.output.resposta || '').trim();
      const capturedEscalated = Boolean(resultData.output.escalonar_humano) || !capturedText;
      const capturedReason =
        String(resultData.output.motivo_escalonamento || '').trim() ||
        (!capturedText ? 'O fluxo automático não gerou conteúdo de resposta.' : '');
      finalReply = {
        resposta: capturedText,
        confianca: !capturedText
          ? 0
          : Math.max(0, Math.min(1, Number(resultData.output.confianca ?? config.limiar_confianca ?? 0.8))),
        escalonar_humano: capturedEscalated,
        motivo_escalonamento: capturedReason || undefined,
        artigos_referenciados: Array.isArray(resultData.output.artigos_referenciados)
          ? resultData.output.artigos_referenciados.map(String)
          : accumulatedFaqRefs.map((r) => r.titulo),
      };
    }

    if (!resultData.haltBranch) {
      for (const edge of getNextConnections(node.id, resultData.branch || 'main')) {
        queue.push({ nodeId: edge.targetNodeId, data: resultData.output });
      }
    }
  }

  // Fallback synthesis if graph ran successfully without an explicit respond_user/ai_agent capture
  if (!finalReply) {
    const lastSuccess = [...traces].reverse().find((t) => t.status === 'success' && t.output);
    const out = lastSuccess?.output || initialData;
    const synthText = String(out.resposta || '').trim();
    const shouldEsc = Boolean(out.escalonar_humano) || !synthText;
    finalReply = {
      resposta: synthText,
      confianca: synthText ? Math.max(0, Math.min(1, Number(out.confianca ?? 0.85))) : 0,
      escalonar_humano: shouldEsc,
      motivo_escalonamento:
        (out.motivo_escalonamento ? String(out.motivo_escalonamento) : '') ||
        (shouldEsc ? 'O fluxo concluído não produziu resposta textual aplicável; encaminhado para equipa humana.' : undefined),
      artigos_referenciados: accumulatedFaqRefs.map((r) => r.titulo),
    };
  }

  return {
    executionId,
    workflowName: workflow.name || agent.nome,
    status: 'success',
    startedAt,
    durationMs: Date.now() - startedMs,
    traces,
    finalReply,
  };
}

/**
 * Executa isoladamente um único nó do fluxo (usado pelo botão "Executar este nó" do Inspector).
 */
export async function executeSingleWorkflowNode(params: {
  node: N8nWorkflowNode;
  agent: SupportAgent;
  config: SupportAiAgentConfig;
  inputData?: Record<string, any>;
  assunto?: string;
  mensagem?: string;
  tenant_id?: string;
  role?: string;
  callbacks: WorkflowRuntimeCallbacks;
}): Promise<{ trace: N8nNodeExecutionTrace; execution: N8nWorkflowExecutionResult }> {
  const { node, agent, config, callbacks } = params;
  const miniWorkflow: N8nWorkflowDefinition = {
    version: 1,
    name: `Teste Unitário · ${node.name}`,
    active: false,
    triggerMode: 'manual',
    nodes: [{ ...node, disabled: false }],
    connections: [],
  };

  const execution = await executeN8nWorkflowGraph({
    workflow: miniWorkflow,
    agent,
    config,
    triggerInput: {
      sandbox: true,
      assunto: String(params.inputData?.assunto ?? params.assunto ?? 'Teste unitário de nó'),
      mensagem: String(params.inputData?.mensagem ?? params.mensagem ?? 'Mensagem de teste do inspector'),
      tenant_id: String(params.inputData?.tenant_id ?? params.tenant_id ?? agent.tenant_id ?? 'global'),
      role: String(params.inputData?.role ?? params.role ?? 'tenant_admin'),
      conversa: params.inputData?.conversa ? String(params.inputData.conversa) : undefined,
      artigos_faq: Array.isArray(params.inputData?.artigos_faq) ? params.inputData.artigos_faq : undefined,
    },
    callbacks,
  });

  const trace: N8nNodeExecutionTrace = execution.traces[0] || {
    nodeId: node.id,
    nodeName: node.name,
    nodeType: node.type,
    status: execution.status,
    startedAt: execution.startedAt,
    durationMs: execution.durationMs,
    input: params.inputData || {},
    error: execution.error,
  };

  return { trace, execution };
}
