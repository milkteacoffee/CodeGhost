import type { Message, Session, SessionMemory } from '../data/types';
import { estimateConversationTokens, needsContextCompaction } from './agentContextWindow';
import { contextCheckpointIndex, messageHistory, replayStart } from './sessionHistory';
import { excerptRecord } from './compactionSampling';
import { CONTEXT_RECOVERY_RETAIN_SHARE } from './contextRejection';
import { sessionContextEpoch } from './contextEpoch';
import {
  buildSessionMemory, canRefineSessionMemory, clipMemoryText, mechanicalFold, MEMORY_MAX_CHARS,
  messageMemoryRecords, runBigCompaction,
} from './sessionMemory';

interface CompactionInput {
  messages: Message[];
  memory?: SessionMemory;
  turnCount: number;
  historyTokens: number;
  inputBudget: number;
  pendingTokens: number;
  force?: boolean;
  /** 新窗口只携带交接记忆，原消息全部留在本地而不继续回放。 */
  reset?: boolean;
}

export interface PreparedCompaction {
  messages: Message[];
  memory?: SessionMemory;
  records?: string[];
  foldedCount: number;
  status: 'unchanged' | 'folded' | 'failed';
}

export function recordCompactionFailure(memory: SessionMemory | undefined, turnCount: number): SessionMemory {
  return {
    ...(memory ?? { text: '', turnAt: 0, updatedAt: new Date().toISOString(), foldedMessages: 0 }),
    failedAtTurn: turnCount,
    failureCount: (memory?.failureCount ?? 0) + 1,
  };
}

const POST_COMPACTION_SHARE = CONTEXT_RECOVERY_RETAIN_SHARE;
const SUMMARY_BUDGET_SHARE = 0.15;
const SUMMARY_OVERHEAD_TOKENS = 40;

function memoryCharBudget(inputBudget: number): number {
  return Math.min(MEMORY_MAX_CHARS, Math.floor(inputBudget * SUMMARY_BUDGET_SHARE) * 4);
}

function keepFrom(input: CompactionInput, start: number, summaryChars: number): number {
  const available = Math.floor(input.inputBudget * POST_COMPACTION_SHARE) - input.pendingTokens
    - Math.ceil(summaryChars / 4) - SUMMARY_OVERHEAD_TOKENS;
  let tokens = 0;
  let boundary = start;
  for (let index = input.messages.length - 1; index >= start; index--) {
    const message = input.messages[index];
    tokens += estimateConversationTokens(messageHistory(message));
    if (message.t !== 'user') continue;
    if (boundary > start && tokens > available) break;
    boundary = index;
  }
  return boundary;
}

export function prepareSessionCompaction(
  input: CompactionInput,
  toRecords: (message: Message) => string[] = messageMemoryRecords,
): PreparedCompaction {
  const unchanged: PreparedCompaction = {
    messages: input.messages, memory: input.memory, foldedCount: 0, status: 'unchanged',
  };
  if ((!input.force && !needsContextCompaction(input.historyTokens, input.inputBudget)) || input.pendingTokens >= input.inputBudget
    || (!input.force && !input.reset && !canRefineSessionMemory(input.turnCount, input.memory))) {
    return unchanged;
  }
  const start = Math.max(replayStart(input.messages, input.memory), contextCheckpointIndex(input.messages));
  const summaryChars = memoryCharBudget(input.inputBudget);
  const boundary = input.reset ? input.messages.length : keepFrom(input, start, summaryChars);
  if (boundary <= start) {
    return unchanged;
  }
  try {
    const folded = input.messages.slice(start, boundary);
    const records = folded.flatMap(toRecords);
    if (!records.length) return unchanged;
    if (input.reset) {
      const user = folded.findLast(message => message.t === 'user' && message.text?.trim());
      const agent = folded.findLast(message => ['text', 'agent', 'done'].includes(message.t) && message.text?.trim());
      records.push('交接锚点（原文摘录，不代表独立验证或新增授权）：'
        + `最近用户要求=${excerptRecord(user?.text ?? '', 600)}；最近回复=${excerptRecord(agent?.text ?? '', 600)}`);
    }
    const text = mechanicalFold(input.memory?.text, records, summaryChars);
    const memory = {
      ...buildSessionMemory(input.memory, text, input.turnCount, folded.length, true),
      beforeTokens: input.historyTokens, inputBudget: input.inputBudget,
      coveredMessages: boundary, throughMessageId: input.messages[boundary - 1].id,
      ...(input.reset ? { windowReset: true } : {}),
      failedAtTurn: input.memory?.failedAtTurn, failureCount: input.memory?.failureCount,
    };
    return { messages: input.messages, memory, records, foldedCount: folded.length, status: 'folded' };
  } catch {
    return { ...unchanged, memory: recordCompactionFailure(input.memory, input.turnCount), status: 'failed' };
  }
}

export function canCompleteSessionCompaction(session: Session | undefined, expected: SessionMemory, epochId?: string | null): boolean {
  return Boolean(session && !session.archivedAt && session.memory?.degraded
    && (epochId === undefined || (sessionContextEpoch(session)?.id ?? null) === epochId)
    && session.memory.turnAt === expected.turnAt && session.memory.updatedAt === expected.updatedAt
    && session.memory.text === expected.text && session.memory.foldedMessages === expected.foldedMessages
    && session.memory.coveredMessages === expected.coveredMessages
    && session.memory.throughMessageId === expected.throughMessageId
    && session.memory.windowReset === expected.windowReset
    && (expected.coveredMessages === undefined || replayStart(session.messages, session.memory) === expected.coveredMessages));
}

const backgroundCompactions = new Map<string, AbortController>();

interface BackgroundCompaction {
  sessionId: string;
  previous?: SessionMemory;
  expected: SessionMemory;
  records: string[];
  route: { providerId: string; model: string; apiKey?: string };
  signal?: AbortSignal;
  taskUsageBudget?: import('./taskUsageBudget').TaskUsageBudget;
  complete: (memory: SessionMemory) => void | Promise<void>;
}

export async function startSessionCompaction(
  input: BackgroundCompaction,
  compact = runBigCompaction,
): Promise<void> {
  backgroundCompactions.get(input.sessionId)?.abort();
  const controller = new AbortController();
  backgroundCompactions.set(input.sessionId, controller);
  const abort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener('abort', abort, { once: true });
  if (input.signal?.aborted) { abort(); }
  let memory: SessionMemory;
  try {
    const result = await compact(input.previous?.text, input.records, { ...input.route, sessionId: input.sessionId, signal: controller.signal, taskUsageBudget: input.taskUsageBudget });
    memory = result.degraded || !result.text.trim()
      ? recordCompactionFailure({ ...input.expected, failureCount: input.previous?.failureCount }, input.expected.turnAt)
      : buildSessionMemory(input.expected, clipMemoryText(result.text,
        input.expected.inputBudget ? memoryCharBudget(input.expected.inputBudget) : MEMORY_MAX_CHARS), input.expected.turnAt, 0, false);
  } catch {
    memory = recordCompactionFailure({ ...input.expected, failureCount: input.previous?.failureCount }, input.expected.turnAt);
  } finally {
    input.signal?.removeEventListener('abort', abort);
    if (backgroundCompactions.get(input.sessionId) === controller) {
      backgroundCompactions.delete(input.sessionId);
    }
  }
  if (!controller.signal.aborted) {
    await input.complete(memory);
  }
}

export function cancelInactiveCompactions(sessions: Session[]): void {
  const activeIds = new Set(sessions.filter(session => !session.archivedAt).map(session => session.id));
  for (const [sessionId, controller] of backgroundCompactions) {
    if (!activeIds.has(sessionId)) {
      controller.abort();
      backgroundCompactions.delete(sessionId);
    }
  }
}
