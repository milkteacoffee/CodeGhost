import type { Message, PowerLevel, Session, SessionMemory } from '../data/types';
import type { ChatMessage } from './chat';
import { isContinuationRequest, selectContinuation, type ContinuationState } from './continuationState';
import { openContinuationCheckpoints } from './continuationCheckpoint';
import {
  countUserTurns, formatMemoryMessage, formatWorkingState,
  planProgressRecords, runBigCompaction, workingStateRecords, canRefineSessionMemory,
} from './sessionMemory';
import { contextInputBudget, estimateConversationTokens, estimateMessageTokens, normalizeContextLimit } from './agentContextWindow';
import { resolveModelRequestBudget } from './modelRequestBudget';
import { prepareSessionCompaction, startSessionCompaction, type PreparedCompaction } from './sessionCompaction';
import { contextCheckpointIndex, sessionHistory, sessionReplayMemory } from './sessionHistory';
import { sessionUsageSnapshot } from './contextUsage';
import { contextTarget, calibratedContextRatio, calibratedContextInputBudget, rememberContextCalibration } from './contextCalibration';
import { rejectedSessionContext } from './contextRejection';
import { markExecutionFailure } from './executionFailure';
import { restoreHistoryContext } from './historyContext';
import { projectFactContext } from './projectFacts';
import { verificationDigest } from './verificationIdentity';
import { indexProjectFacts, type FactIndex } from './projectFactChecks';
import type { FactVersion } from './historyTypes';
import { recoverSessionRules } from './sessionRules';
import { learnSkillCandidates } from './skillLearning';
import { isTauri } from './keyring';
import { supportsPersistentHistory, EPHEMERAL_HISTORY_NOTICE } from './nativeRuntimeCapabilities';
import { createContextEpochTracker, sessionContextEpoch, type ContextEpoch } from './contextEpoch';
export { sessionHistory } from './sessionHistory';

export interface TurnInput {
  text: string;
  interactionMode?: 'chat' | 'execute';
  contextMode?: 'conversation' | 'current-task';
  retry?: boolean;
  /** 显式续做标志：宿主在 UI 上选择“继续”时携带，等价于续做短语，但不依赖文本判断。 */
  continuation?: boolean;
  content?: ChatMessage['content'];
}

export interface TurnContext {
  session: Session;
  maxContextTokens?: number;
  reasoningLevel?: PowerLevel;
  providerId: string;
  model: string;
  apiKey?: string;
  signal?: AbortSignal;
  taskUsageBudget?: import('./taskUsageBudget').TaskUsageBudget;
}

export interface TurnDeps {
  persist: (patch: Partial<Session>) => void | Promise<void>;
  notify?: (message: string, kind?: 'info' | 'degraded') => void;
  persistLater?: (patch: Partial<Session>, guard: { turnAt: number; expected: SessionMemory; epochId: string | null }) => void | Promise<void>;
  compact?: typeof runBigCompaction;
  /** 桌面宿主须先建立审批与取消通道，再启动后台模型请求。 */
  beforeRefinement?: () => Promise<void>;
}

export interface PreparedTurn {
  contextEpoch?: ContextEpoch;
  messages: Message[];
  turnCount: number;
  memory?: SessionMemory;
  memoryMessage?: ChatMessage;
  workingStateMessage?: ChatMessage;
  projectFactDigest?: string;
  projectFactIndex?: FactIndex;
  continuationState?: ContinuationState;
  history: ChatMessage[];
  folded?: { count: number; reason: 'input-budget' | 'provider-rejection' | 'window-reset'; degraded: boolean };
}

/** 未提交的准备不占用轮次；已经完成的历史整理继续保留。 */
export function unsubmittedTurnPatch(session: Session): Partial<Session> {
  return {
    status: session.status, badge: session.badge, meta: session.meta, model: session.model,
    startedAt: session.startedAt, completedAt: session.completedAt, attention: session.attention,
    streamText: session.streamText, streamThinking: session.streamThinking,
    turnCount: session.turnCount ?? countUserTurns(session.messages), continuationState: session.continuationState,
  };
}

export async function prepareSessionTurn(
  input: TurnInput,
  context: TurnContext,
  deps: TurnDeps,
): Promise<PreparedTurn> {
  context.signal?.throwIfAborted();
  const resume = /^\/resume(?:\s|$)/i.test(input.text.trim());
  if (resume && !input.continuation) input = { ...input, continuation: true };
  const freshTask = input.contextMode === 'current-task' && !input.retry && !input.continuation;
  const conversationOnly = input.interactionMode === 'chat';
  const captured = freshTask || conversationOnly ? {
    ruleCapture: context.session.ruleCapture,
    skillCandidates: conversationOnly ? context.session.skillCandidates ?? [] : learnSkillCandidates(context.session.skillCandidates ?? [], input.text,
      `${context.session.id}:${context.session.messages.length}`, context.session.workspacePath || ''),
  } : await recoverSessionRules(context.session, context.signal, input.text);
  if (JSON.stringify(captured.ruleCapture) !== JSON.stringify(context.session.ruleCapture)
    || JSON.stringify(captured.skillCandidates) !== JSON.stringify(context.session.skillCandidates ?? [])) {
    await deps.persist(captured);
  }
  if (context.session.contextUsage) rememberContextCalibration(context.session.id, context.session.contextUsage);
  let session = freshTask ? context.session : await restoreHistoryContext(context.session, context.signal,
    Math.max(0, historyInputBudget(context) - estimateMessageTokens({ role: 'user', content: input.content ?? input.text })));
  if (session !== context.session) {
    await deps.persist({ messages: session.messages, memory: session.memory });
    context = { ...context, session };
  }
  if (session.contextUsage) rememberContextCalibration(session.id, session.contextUsage);
  const persistentHistory = supportsPersistentHistory();
  if (!persistentHistory) notifyTurn(deps, EPHEMERAL_HISTORY_NOTICE, 'degraded');
  const activeFacts: FactVersion[] = [];
  const readFacts = !conversationOnly && session.workspacePath && isTauri() && persistentHistory;
  const facts = readFacts ? await projectFactContext(session.projectRootPath || session.workspacePath!, context.signal, items => activeFacts.push(...items)) : undefined;
  const projectFactIndex = readFacts ? indexProjectFacts(activeFacts) : undefined;
  const projectFactDigest = facts ? verificationDigest(String(facts.content)) : undefined;
  const turnCount = (session.turnCount ?? countUserTurns(session.messages)) + (input.retry ? 0 : 1);
  if (input.contextMode === 'current-task' && !input.retry && !input.continuation) {
    await deps.persist({ turnCount, continuationState: null, recordedUsage: sessionUsageSnapshot(session) });
    context.signal?.throwIfAborted();
    return { messages: session.messages, turnCount, history: [], workingStateMessage: facts, projectFactDigest, projectFactIndex, contextEpoch: sessionContextEpoch(session) };
  }
  if (!freshTask && !conversationOnly && (input.continuation || isContinuationRequest(input.text))) {
    const checkpoints = await openContinuationCheckpoints(session.id, session.projectRootPath || session.workspacePath);
    const restored = checkpoints?.restored().state;
    if (restored && (!session.continuationState || session.continuationState.taskId === restored.taskId)) session = { ...session, continuationState: restored };
  }
  const memory = sessionReplayMemory(session.messages, session.memory);
  const turn: PreparedTurn = {
    projectFactDigest,
    projectFactIndex,
    contextEpoch: sessionContextEpoch(session),
    messages: session.messages, turnCount, memory, history: sessionHistory(session.messages, memory),
    continuationState: conversationOnly ? undefined : selectContinuation(session, input.text, Boolean(input.retry || input.continuation)),
  };
  const persistState = { ...(!conversationOnly ? { continuationState: turn.continuationState || null } : {}), recordedUsage: sessionUsageSnapshot(session) };
  context.taskUsageBudget?.bindContinuation(turn.continuationState?.taskId);
  const rejected = rejectedSessionContext(session, contextTarget(context.providerId, context.model));
  const legacyReset = !turn.memory?.windowReset && contextCheckpointIndex(turn.messages) < 0
    && (!!turn.memory?.coveredMessages || turn.messages.some(message => message.compaction
      && !message.compaction.active && !message.compaction.failed && message.compaction.droppedMessages > 0));
  if (rejected) {
    rememberContextCalibration(session.id, rejected);
    await deps.persist({ contextUsage: rejected });
    context.signal?.throwIfAborted();
  }
  if (!input.retry || rejected || legacyReset) {
    await compactTurn(turn, input.content ?? input.text, context,
      { ...deps, persist: patch => deps.persist({ ...patch, ...persistState }) },
      rejected ? 'provider-rejection' : legacyReset ? 'window-reset' : undefined);
  }
  else await deps.persist(persistState);
  context.signal?.throwIfAborted();
  turn.memoryMessage = turn.memory ? formatMemoryMessage(turn.memory) : undefined;
  if (conversationOnly) return turn;
  turn.workingStateMessage = formatWorkingState([
    ...planProgressRecords(turn.messages), ...workingStateRecords(turn.messages),
    ...(turn.continuationState ? ['续做未完成证据（不授予权限）：' + JSON.stringify({
      plan: turn.continuationState.plan, verification: turn.continuationState.verification, delivery: turn.continuationState.delivery,
      edits: turn.continuationState.edits.map(([, item]) => item),
      failedCommands: turn.continuationState.commands.map(([identity, failure]) => ({ identity, ...failure })),
      subAgents: turn.continuationState.subAgents, unresolved: turn.continuationState.unresolved,
      operationReceipts: turn.continuationState.operationReceipts, operationOutcomeUnknown: turn.continuationState.operationOutcomeUnknown,
    })] : []),
  ]);
  if (facts) turn.workingStateMessage = { role: 'user', content: String(facts.content)
    + (turn.workingStateMessage ? '\n' + String(turn.workingStateMessage.content) : '') };
  return turn;
}

async function compactTurn(turn: PreparedTurn, content: ChatMessage['content'], context: TurnContext, deps: TurnDeps,
  reason?: 'provider-rejection' | 'window-reset'): Promise<void> {
  const force = reason !== undefined;
  const inputBudget = historyInputBudget(context);
  const pendingTokens = estimateMessageTokens({ role: 'user', content });
  const previousSummary = turn.memory && formatMemoryMessage(turn.memory);
  const historyTokens = estimateConversationTokens(turn.history) + pendingTokens
    + (previousSummary ? estimateMessageTokens(previousSummary) : 0);
  const prepared = prepareSessionCompaction({
    messages: turn.messages, memory: turn.memory, turnCount: turn.turnCount, historyTokens, inputBudget, pendingTokens, force, reset: true,
  });
  if (prepared.status === 'unchanged') {
    await deps.persist({ turnCount: turn.turnCount });
    if (force) throw markExecutionFailure(new Error('CONTEXT_RECOVERY_BLOCKED: 上游已拒绝此上下文，当前任务或固定内容无法通过历史整理缩小；本次未重发，请减少输入或核对真实模型窗口。'), 'configuration');
    return;
  }
  turn.memory = prepared.memory;
  turn.history = sessionHistory(turn.messages, turn.memory);
  const nextEpoch = prepared.status === 'folded' ? createContextEpochTracker({ sessionId: context.session.id,
    workspace: context.session.projectRootPath || context.session.workspacePath }, turn.contextEpoch).commit({
      committed: true, reason: reason === 'provider-rejection' ? 'forced-window' : 'automatic-summary',
      droppedMessages: prepared.foldedCount, beforeTokens: historyTokens,
      afterTokens: estimateConversationTokens([...turn.history, ...[turn.memory && formatMemoryMessage(turn.memory)]
        .filter((item): item is ChatMessage => Boolean(item))]) + pendingTokens,
    }) : turn.contextEpoch;
  await deps.persist({ memory: turn.memory, turnCount: turn.turnCount, contextEpoch: nextEpoch });
  turn.contextEpoch = nextEpoch;
  if (prepared.status === 'failed') {
    if (force) throw markExecutionFailure(new Error('CONTEXT_RECOVERY_FAILED: 上游超限后的本地整理失败，原始历史保留，本次未重发。'), 'configuration');
    notifyTurn(deps, '会话整理未完成，原始历史仍保留；本次按请求窗口继续', 'degraded');
    return;
  }
  turn.folded = { count: prepared.foldedCount, reason: reason ?? 'input-budget', degraded: true };
  notifyTurn(deps, reason === 'provider-rejection' ? '上游已判定上下文超限，已先在本地整理历史再继续；未追加摘要模型请求，原始消息仍可查看'
    : '已用交接记忆开启新上下文窗口，旧工具输出不再自动回放；原始消息仍可查看', 'info');
  if (force || !canRefineSessionMemory(turn.turnCount, context.session.memory)) return;
  await refineTurnMemory({ turn, prepared, context }, deps);
}

function historyInputBudget(context: TurnContext): number {
  const contextLimit = normalizeContextLimit(context.maxContextTokens);
  const reserve = resolveModelRequestBudget({ target: context, reasoningLevel: context.reasoningLevel,
    maxContextTokens: contextLimit }).maxOutputTokens;
  const ratio = calibratedContextRatio(context.session.id, contextTarget(context.providerId, context.model));
  return Math.min(Math.floor(contextInputBudget(contextLimit, reserve) / ratio),
    calibratedContextInputBudget(context.session.id, contextTarget(context.providerId, context.model)) ?? Infinity);
}

async function refineTurnMemory(
  input: { turn: PreparedTurn; prepared: PreparedCompaction; context: TurnContext },
  deps: TurnDeps,
): Promise<void> {
  const { turn, prepared, context } = input;
  const expected = prepared.memory!;
  const expectedEpoch = turn.contextEpoch;
  const refinement = startSessionCompaction({
    sessionId: context.session.id, previous: sessionReplayMemory(turn.messages, context.session.memory), expected, records: prepared.records!,
    route: { providerId: context.providerId, model: context.model, apiKey: context.apiKey },
    signal: context.signal, taskUsageBudget: context.taskUsageBudget,
    complete: async memory => {
      const contextEpoch = memory.degraded ? expectedEpoch : createContextEpochTracker({ sessionId: context.session.id,
        workspace: context.session.projectRootPath || context.session.workspacePath }, expectedEpoch).commit({
          committed: true, reason: 'background-summary', droppedMessages: 0,
          beforeTokens: estimateConversationTokens([formatMemoryMessage(expected)].filter((item): item is ChatMessage => Boolean(item))),
          afterTokens: estimateConversationTokens([formatMemoryMessage(memory)].filter((item): item is ChatMessage => Boolean(item))),
        });
      if (deps.persistLater) {
        await deps.persistLater({ memory, contextEpoch }, { turnAt: expected.turnAt, expected, epochId: expectedEpoch?.id ?? null });
      } else {
        await deps.persist({ memory, contextEpoch });
        turn.memory = memory;
        turn.contextEpoch = contextEpoch;
        turn.folded!.degraded = memory.degraded === true;
      }
    },
  }, async (previous, records, options) => {
    await deps.beforeRefinement?.();
    options.signal?.throwIfAborted();
    return (deps.compact ?? runBigCompaction)(previous, records, options);
  });
  if (deps.persistLater) {
    void refinement.catch(() => notifyTurn(deps, '后台记忆保存失败，已保留先前机械折叠版本', 'degraded'));
  } else {
    await refinement;
  }
}

function notifyTurn(deps: TurnDeps, message: string, kind: 'info' | 'degraded'): void {
  try { deps.notify?.(message, kind); }
  catch { console.warn('会话通知失败，回合继续执行'); }
}
