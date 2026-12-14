import type { Session, PlanBlock, VerificationRecord } from '../data/types';
import type { AgentRunResult } from './agentTypes';
import type { ToolCall, ToolResult } from './tools';
import { createEditFailureGuard, createCommandFailureGuard, type EditFailureSnapshot, type CommandFailureSnapshot } from './progressGuard';
import { createVerificationState } from './verificationState';
import { inspectCommandObservation, inspectVerificationResult } from './commandVerificationEvidence';
import { commandDidNotStart } from './commandOutcome';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { sessionProjectRoot } from './sessionProjectBinding';
import { createSubAgentOutcomes } from './subAgentOutcomes';
import type { SubAgentTask } from './subAgents';
import { createDeliveryTracker, needsWorkspaceDelivery, updateDeliveryRequirement } from './taskDelivery';
import { classifyToolFailure, createMcpFailureGuard } from './toolRecovery';

/** 整批分发失败标记的本地前缀：用于在不破坏逐子任务身份债务的前提下重算 unresolved。 */
const DISPATCH_MARKER = '[dispatch-debt]';

/** 规范化序列化：按键排序，使同规格分发在不同轮次得到稳定哈希。 */
function canonical(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = canonical((value as Record<string, unknown>)[key]);
  return out;
}
function stable(value: unknown): string {
  return JSON.stringify(canonical(value));
}
function dispatchSpec(call: ToolCall): unknown {
  const args = call.arguments || {};
  return args.value ?? args.tasks ?? args;
}
function dispatchSpecKey(call: ToolCall): string {
  return stable(dispatchSpec(call));
}
function dispatchSummary(call: ToolCall): string {
  const spec = dispatchSpec(call);
  const tasks = Array.isArray(spec) ? spec : [];
  const parts = tasks.slice(0, 12).map((task: any) => task?.id ?? task?.title ?? (typeof task === 'string' ? task : '')).filter(Boolean);
  return parts.length ? parts.join('、') : '未知子任务';
}

export interface ContinuationState {
  projectFactDigest?: string;
  projectFactIndex?: import('./projectFactChecks').FactIndex;
  version: 1;
  sessionId: string;
  taskId: string;
  workspace: string;
  edits: EditFailureSnapshot;
  commands: CommandFailureSnapshot;
  subAgents?: string[];
  verification?: VerificationRecord;
  delivery?: import('./taskDelivery').WorkspaceDelivery;
  plan?: PlanBlock;
  /** 没有足够身份可逐项恢复的旧证据，保守保留并明确报告。 */
  unresolved?: string[];
  /** 整批子任务分发失败债务：按分发规格哈希为键登记，同规格成功分发才解除。 */
  dispatchFailures?: [string, string][];
  /** 宿主回执中的未知副作用跨轮保留，模型总结不能解除。 */
  operationOutcomeUnknown?: boolean;
  operationReceipts?: string[];
  operationJournalKey?: string;
  mcpFailures?: string[];
}

export function isNewTaskRequest(text: string): boolean {
  const request = text.trim();
  return /^(?:请\s*)?(?:(?:继续|接着|开始)(?:做|开发|修复|执行)?\s*)?(?:一个)?新(?:任务|项目)/.test(request)
    || /^(?:please\s+)?(?:(?:continue|resume|start)\s+)?(?:a\s+)?new\s+(?:task|project)\b/i.test(request);
}

export function selectContinuation(session: Session, text: string, explicit = false): ContinuationState | undefined {
  const request = text.trim();
  if (isNewTaskRequest(request)) return;
  if (!explicit && !/^(?:请\s*)?(?:继续|接着(?:做|开发|修复|执行)|continue\b|\/?resume\b)/i.test(request)) return;
  if (session.continuationState !== undefined) {
    const saved = session.continuationState;
    if (!saved) return;
    const workspace = sessionWorkspaceKey(saved.workspace);
    const legacyCopy = saved.version === 1 && saved.sessionId !== session.id
      && saved.sessionId === session.parentSessionId
      && !(session as Session & { forkOrigin?: unknown }).forkOrigin
      && workspace !== undefined && workspace === sessionWorkspaceKey(sessionProjectRoot(session));
    return { ...structuredClone(saved), ...(legacyCopy ? { sessionId: session.id, taskId: `copy:${session.id}` } : {}) };
  }
  // 兼容旧会话：在压缩之前读取完整消息；不从模型摘要或 badge 文案反推状态。
  const plan = session.messages.findLast(message => message.plan)?.plan;
  const verification = session.lastVerification || session.messages.findLast(message => message.verification)?.verification;
  const delivery = session.messages.findLast(message => message.delivery)?.delivery;
  const pendingDelivery = needsWorkspaceDelivery(delivery) || delivery?.required && verification?.status !== 'passed';
  const pendingPlan = plan && ['approved', 'interrupted'].includes(plan.status) && plan.steps.some(step => step.s !== 'done');
  if (!pendingPlan && !pendingDelivery && (!verification || verification.status === 'passed')) return;
  return { version: 1, sessionId: session.id, taskId: plan?.planId || `legacy:${session.id}`,
    workspace: sessionProjectRoot(session), edits: [], commands: [],
    plan: pendingPlan ? structuredClone(plan) : undefined,
    delivery: pendingDelivery ? structuredClone(delivery) : undefined,
    verification: verification?.status !== 'passed' ? structuredClone(verification) : undefined };
}

export function isContinuationRequest(text: string): boolean {
  return !isNewTaskRequest(text) && /^(?:请\s*)?(?:继续|接着|continue\b|\/?resume\b)/i.test(text.trim());
}

/** 运行宿主提供输入并观察真实工具结果；状态不授予权限，不触发重放。 */
export function createContinuationTracker(sessionId: string, workspace: string, seed?: ContinuationState, deliveryRequired?: boolean, request?: string, taskId?: string, projectFactDigest?: string, projectFactIndex?: ContinuationState['projectFactIndex']) {
  const bound = seed ? sessionWorkspaceKey(seed.workspace) : undefined;
  if (seed && (seed.version !== 1 || seed.sessionId !== sessionId || bound === undefined || bound !== sessionWorkspaceKey(workspace))) {
    throw new Error('续做证据不属于当前会话或工作区');
  }
  const state: ContinuationState = seed ? structuredClone(seed) : {
    version: 1, sessionId, taskId: taskId ?? crypto.randomUUID(), workspace, edits: [], commands: [], dispatchFailures: [],
  };
  if (projectFactDigest) state.projectFactDigest = projectFactDigest;
  else delete state.projectFactDigest;
  if (projectFactIndex) state.projectFactIndex = projectFactIndex;
  else delete state.projectFactIndex;
  state.dispatchFailures = state.dispatchFailures || [];
  const edits = createEditFailureGuard(state.edits);
  const commands = createCommandFailureGuard(state.commands, workspace);
  const mcpFailures = createMcpFailureGuard(state.mcpFailures);
  const subAgents = createSubAgentOutcomes(state.subAgents);
  const verification = createVerificationState(workspace, state.verification);
  const delivery = createDeliveryTracker(state.delivery, request);
  if (deliveryRequired !== undefined) state.delivery = delivery.snapshot(deliveryRequired);
  let currentPlan: PlanBlock | undefined;
  return {
    pendingOperations(key: string, ids: string[]) {
      if (state.operationJournalKey && state.operationJournalKey !== key && state.operationReceipts?.length) state.operationOutcomeUnknown = true;
      state.operationJournalKey = key; state.operationReceipts = [...ids];
    },
    confirmMcpOperations(identities: readonly string[]) { mcpFailures.confirmFromHost(identities); },
    snapshot() {
      return structuredClone({ ...state, edits: edits.snapshot(), commands: commands.snapshot(), subAgents: subAgents.snapshot(),
        mcpFailures: mcpFailures.snapshot(),
        verification: state.verification?.platformChecks ? state.verification : verification.snapshot(0), dispatchFailures: state.dispatchFailures! });
    },
    recordPlatformVerification(record: VerificationRecord) {
      state.verification = structuredClone(record);
    },
    requireChanges(request: string) {
      delivery.requireChanges(request);
      state.delivery = delivery.snapshot(updateDeliveryRequirement(state.delivery?.required === true, request));
    },
    subAgent(task: Readonly<SubAgentTask>) {
      subAgents.observe([task]);
    },
    observe(call: ToolCall, result: ToolResult, isVerification: boolean, mutated = false) {
      mcpFailures.observe(call, result);
      if (!result.success && classifyToolFailure(call, result) === 'outcome-unknown') {
        if (result.operationReceiptId) state.operationReceipts = [...new Set([...(state.operationReceipts || []), result.operationReceiptId])];
        else state.operationOutcomeUnknown = true;
      }
      if (call.name === 'complete_subagent_recovery') subAgents.acceptRecovery(result);
      delivery.observe(call, result);
      if (state.delivery) state.delivery = delivery.snapshot(state.delivery.required);
      // 整批子任务分发按其规格哈希记账：失败则登记债务，成功则解除同规格债务。
      // 逐子任务的成败由 onSubAgentUpdate → subAgent 记录，避免与分发结果双重记账。
      if (call.name === 'dispatch_subagents') {
        const spec = dispatchSpecKey(call);
        state.dispatchFailures = state.dispatchFailures!.filter(([key]) => key !== spec);
        if (!result.success && (!Array.isArray(result.result?.tasks) || !result.result.tasks.length)) {
          state.dispatchFailures.push([spec, `${DISPATCH_MARKER}子任务分发失败，未产生可验收的子任务：${dispatchSummary(call)}`]);
        }
        if (mutated) verification.invalidate(0);
        return;
      }
      edits.observe(call, result);
      if (!isVerification) commands.observe(call, result);
      const observation = call.name === 'exec_command' && !commandDidNotStart(result)
        ? inspectCommandObservation(result.result?.workspace_changes) : undefined;
      if (observation && observation.status !== 'unchanged') verification.invalidate(0, observation.diagnostic);
      if (isVerification) {
        const evidence = inspectVerificationResult(result, result.verification);
        if (!evidence.check) verification.requireExecution(0);
        else verification.observe(call, evidence.check, 0);
      }
      // 检查自身也可能改动文件，必须在记录结果后使通过证据失效。
      if (mutated) verification.invalidate(0, observation?.diagnostic);
    },
    plan(plan: PlanBlock) {
      currentPlan = structuredClone(plan);
      if (!state.plan || (state.plan.planId && state.plan.planId === plan.planId)) state.plan = structuredClone(plan);
    },
    finish(result: AgentRunResult): AgentRunResult {
      state.edits = edits.snapshot();
      state.commands = commands.snapshot();
      state.mcpFailures = mcpFailures.snapshot();
      state.subAgents = subAgents.snapshot();
      state.delivery = result.delivery ? structuredClone(result.delivery) : state.delivery;
      const inherited = verification.snapshot(0);
      state.verification = result.verification?.platformChecks ? structuredClone(result.verification)
        : state.verification?.platformChecks ? state.verification : inherited
        ? { ...inherited, repairRounds: result.verification?.repairRounds ?? seed?.verification?.repairRounds ?? 0 }
        : result.verification || inherited;
      if (state.plan?.status === 'done' && state.plan.steps.every(step => step.s === 'done')) state.plan = undefined;
      // 重算未解决证据：先剔除上一轮带标记的分发债务（已由 dispatchFailures 权威保存），再按当前真实债务重建。
      const carried = (state.unresolved || []).filter(message => !message.startsWith(DISPATCH_MARKER));
      const unresolved = new Set(carried);
      if (result.planIncomplete && !state.plan && !currentPlan && !subAgents.incomplete() && !mcpFailures.incomplete()) unresolved.add('子任务或计划缺少可跨轮核验的身份，请重新验收原任务');
      if (result.editIncomplete && !state.edits.length) unresolved.add('旧编辑失败缺少目标身份');
      if (result.commandIncomplete && !state.commands.length) unresolved.add('旧命令失败缺少执行身份');
      for (const [, message] of state.dispatchFailures!) unresolved.add(message);
      state.unresolved = [...unresolved];
      const planIncomplete = result.planIncomplete || mcpFailures.incomplete() || Boolean(state.plan) || subAgents.incomplete() || state.dispatchFailures!.length > 0 || unresolved.size > 0;
      return { ...result,
        operationOutcomeUnknown: result.operationOutcomeUnknown || state.operationOutcomeUnknown || !!state.operationReceipts?.length || undefined,
        editIncomplete: result.editIncomplete || edits.incomplete() || undefined,
        commandIncomplete: result.commandIncomplete || commands.incomplete() || undefined,
        commandApprovalPending: result.commandApprovalPending || commands.approvalPending() || undefined,
        commandExecutionPending: (result.commandIncomplete || commands.incomplete())
          && (!result.commandIncomplete || result.commandExecutionPending)
          && (!commands.incomplete() || commands.executionPending()) || undefined,
        planIncomplete: planIncomplete || undefined,
        verification: state.verification,
        continuationState: structuredClone(state),
        text: (state.operationOutcomeUnknown || !!state.operationReceipts?.length || Boolean(state.plan) || subAgents.incomplete() || unresolved.size > 0 || state.dispatchFailures!.length > 0 || state.verification?.status === 'failed' || state.verification?.status === 'not-run' || edits.incomplete() || commands.incomplete())
          ? '当前任务仍有未完成证据，尚不能标记完成。' + (state.plan ? '计划请通过原计划的安全重试入口重新验收。' : '') + '\n\n' + result.text : result.text,
      };
    },
  };
}
