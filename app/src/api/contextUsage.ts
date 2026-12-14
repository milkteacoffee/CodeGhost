import type { ChatContent, ChatMessage } from './chat';
import { nativeToolFootprint, type ToolWireProtocol } from './modelToolWire';
import type { ToolDefinition } from './toolSchemas';
import { matchingReplay, reasoningReplayTokens } from './reasoningReplay';
import type { Session } from '../data/types';
import { contextCheckpointIndex, replayStart, sessionHistory, sessionReplayMemory } from './sessionHistory';
import { estimateTextTokens as tokens } from './textTokenEstimate';
import { contextCalibrationRatio, type ContextTarget } from './contextCalibration';
import { validContextRejection, type ContextRejection } from './contextRejection';

export const CONTEXT_CATEGORIES = ['messages', 'systemTools', 'skills', 'systemPrompt', 'mcpTools', 'other'] as const;
export type ContextCategory = typeof CONTEXT_CATEGORIES[number];
export interface ContextUsage {
  /** 显式缓存对象的保守额外输入预留；不表示本次服务已经读取或命中。 */
  cachedInputReservation?:number;
  /** 活动原文尚未展开，仅保留最近记录，不能将未加载正文按零重新估算。 */
  pendingHistory?: boolean;
  source?: 'saved-history' | 'retained-history';
  categories: Record<ContextCategory, number>;
  toolBreakdown?: { definitions: number; inputs: number; results: number };
  nativeTools?: { protocol: ToolWireProtocol; count: number; bytes: number; estimatedTokens: number };
  overhead?: Record<ContextCategory, number>;
  estimatedTotal: number;
  reportedTotal?: number;
  observedAt?: number;
  containsMedia: boolean;
  target?: ContextTarget;
  calibration?: number;
  rejection?: ContextRejection;
  /** 上游拒绝后采用的会话整理目标，不是模型真实窗口。 */
  recoveryInputBudget?: number;
}

const toolCategory = (name: string): ContextCategory => name === 'read_skill' || name === 'read_skill_resource' ? 'skills'
  : name.startsWith('mcp_') ? 'mcpTools' : 'systemTools';

function contentTokens(content: ChatContent): number {
  if (typeof content === 'string') return tokens(content);
  return content.reduce((total, part) => total + (part.type === 'text' ? tokens(part.text) : part.type === 'image_url' ? 1024 : 0), 0);
}

export function measureContextUsage(messages: readonly ChatMessage[], tools: readonly ToolDefinition[], target?: ContextTarget): ContextUsage {
  const categories: ContextUsage['categories'] = { messages: 0, systemTools: 0, skills: 0, systemPrompt: 0, mcpTools: 0, other: 0 };
  const overhead = { ...categories };
  const toolBreakdown = { definitions: 0, inputs: 0, results: 0 };
  let containsMedia = false;
  for (const message of messages) {
    const replay = target ? matchingReplay(message.reasoningReplay, target, target.protocol) : message.reasoningReplay;
    const nativeOutput = message.role === 'assistant' && replay?.protocol === 'responses' && replay.output?.length
      ? replay.output : undefined;
    if (message.role === 'system') { overhead.systemPrompt += contentTokens(message.content); overhead.other += 4; }
    categories[message.role === 'system' ? 'systemPrompt' : message.contextCategory ?? 'messages'] += nativeOutput
      ? nativeOutput.filter(item => item.type === 'message').reduce((total, item) => total + tokens(JSON.stringify(item)), 0)
      : contentTokens(message.content);
    containsMedia ||= Array.isArray(message.content) && message.content.some(part => part.type !== 'text');
    categories.other += 4;
    categories.other += reasoningReplayTokens(message.reasoningReplay, target);
    for (const exchange of message.toolExchange ?? []) {
      const nativeCall = nativeOutput?.find(item => item.type === 'function_call' && item.call_id === exchange.call.id);
      const input = tokens(JSON.stringify(nativeCall ?? exchange.call)), result = tokens(exchange.content);
      categories[toolCategory(exchange.call.name)] += input + result;
      toolBreakdown.inputs += input; toolBreakdown.results += result;
      categories.other += 4;
    }
  }
  const native = target && tools.length ? nativeToolFootprint(tools, target.protocol) : undefined;
  const definitions = native?.entries ?? tools.map(tool => ({ name: tool.name, tokens: tokens(JSON.stringify(tool)) }));
  for (const tool of definitions) {
    toolBreakdown.definitions += tool.tokens;
    const category = tool.name.startsWith('mcp_') ? 'mcpTools' : 'systemTools';
    overhead[category] += tool.tokens; categories[category] += tool.tokens;
  }
  if (native) { overhead.other += native.framingTokens; categories.other += native.framingTokens; }
  return { categories, overhead, toolBreakdown,
    ...(native && target ? { nativeTools: { protocol: target.protocol, count: tools.length, bytes: native.bytes, estimatedTokens: native.estimatedTokens } } : {}), estimatedTotal: Object.values(categories).reduce((total, count) => total + count, 0), containsMedia,
    ...(target ? { target } : {}) };
}

export function withReportedContextUsage(usage: ContextUsage, inputTokens: number | undefined, estimated?: boolean): ContextUsage {
  if (estimated || !Number.isSafeInteger(inputTokens) || inputTokens! < 0) return usage;
  const { rejection: _rejection, ...confirmed } = usage;
  const reported = { ...confirmed, reportedTotal: inputTokens };
  return usage.target ? { ...reported, calibration: contextCalibrationRatio(reported) } : reported;
}

export function notifyContextUsage(observer: ((usage: ContextUsage) => void) | undefined, usage: ContextUsage): void {
  try { observer?.(usage); }
  catch { console.warn('上下文用量展示未同步，不影响当前模型请求'); }
}

export function validContextUsage(value: ContextUsage | undefined): value is ContextUsage {
  if (!value || !value.categories || !CONTEXT_CATEGORIES.every(category => Number.isSafeInteger(value.categories[category]) && value.categories[category] >= 0)) return false;
  const total = CONTEXT_CATEGORIES.reduce((sum, category) => sum + value.categories[category], 0);
  return (value.source === undefined || value.source === 'saved-history' || value.source === 'retained-history') && Number.isSafeInteger(total) && total === value.estimatedTotal
    && (value.cachedInputReservation===undefined||Number.isSafeInteger(value.cachedInputReservation)&&value.cachedInputReservation>0&&value.cachedInputReservation<=2000000&&value.cachedInputReservation<=value.categories.other)
    && (value.toolBreakdown === undefined || ['definitions','inputs','results'].every(key => Number.isSafeInteger(value.toolBreakdown![key as keyof NonNullable<ContextUsage['toolBreakdown']>]) && value.toolBreakdown![key as keyof NonNullable<ContextUsage['toolBreakdown']>] >= 0) && Object.values(value.toolBreakdown).reduce((sum, count) => sum + count, 0) <= value.estimatedTotal)
    && (value.nativeTools === undefined || value.nativeTools !== null && typeof value.nativeTools === 'object'
      && ['openai','responses','anthropic','gemini'].includes(value.nativeTools.protocol)
      && ['count','bytes','estimatedTokens'].every(key => Number.isSafeInteger(value.nativeTools![key as 'count'|'bytes'|'estimatedTokens']) && value.nativeTools![key as 'count'|'bytes'|'estimatedTokens'] > 0)
      && value.nativeTools.estimatedTokens <= value.estimatedTotal
      && (!value.target || value.nativeTools.protocol === value.target.protocol))
    && (value.reportedTotal === undefined || Number.isSafeInteger(value.reportedTotal) && value.reportedTotal >= 0)
    && (value.calibration === undefined || Number.isFinite(value.calibration) && value.calibration >= 1)
    && (value.rejection === undefined || validContextRejection(value.rejection))
    && (value.recoveryInputBudget === undefined || Number.isSafeInteger(value.recoveryInputBudget) && value.recoveryInputBudget > 0)
    && (value.target === undefined || value.target !== null && typeof value.target === 'object'
      && typeof value.target.providerId === 'string' && typeof value.target.model === 'string'
      && ['openai', 'responses', 'anthropic', 'gemini'].includes(value.target.protocol)
      && (value.target.endpoint === undefined || typeof value.target.endpoint === 'string'));
}

export function restoredContextUsage(usage: ContextUsage | undefined, session: Pick<Session, 'messages' | 'memory'>): ContextUsage | undefined {
  const valid = validContextUsage(usage);
  if (valid && (usage.estimatedTotal > 0 || (usage.reportedTotal ?? 0) > 0)) return usage;
  if (hasUnloadedContext(session)) return;
  const history = sessionHistory(session.messages, session.memory);
  const memoryText = sessionReplayMemory(session.messages, session.memory)?.text;
  if (typeof memoryText === 'string' && memoryText.trim()) history.unshift({ role: 'user', content: memoryText });
  return history.length ? { ...measureContextUsage(history, []), source: 'saved-history' } : valid ? usage : undefined;
}

export function hasUnloadedContext(session: Pick<Session, 'messages' | 'memory'>): boolean {
  const start = replayStart(session.messages, session.memory);
  const checkpoint = Math.max(contextCheckpointIndex(session.messages), session.messages.findLastIndex(message => message.historyRef?.checkpoint));
  return session.messages.slice(Math.max(start, checkpoint)).some(message => message.historyRef)
    || checkpoint >= start && !!session.messages.slice(start, checkpoint).findLast(message => message.t === 'user')?.historyRef;
}

export function contextUsageTotal(usage: ContextUsage): number {
  return (usage.reportedTotal ?? 0) > 0 ? usage.reportedTotal!
    : Math.ceil(usage.estimatedTotal * contextCalibrationRatio(usage));
}

export function sessionContextUsage(usage: ContextUsage | undefined, session: Pick<Session, 'messages' | 'memory'>,
  runtime?: { active: boolean; startedAt?: string; streamText?: string }): ContextUsage | undefined {
  const startedAt = Date.parse(runtime?.startedAt ?? '');
  if (runtime?.active && Number.isFinite(startedAt) && validContextUsage(usage)
    && Number.isSafeInteger(usage.observedAt) && usage.observedAt! >= startedAt) {
    const output = runtime.streamText ? tokens(runtime.streamText) + 4 : 0;
    return { ...usage, source: 'retained-history', reportedTotal: undefined, calibration: contextCalibrationRatio(usage),
      categories: { ...usage.categories, messages: usage.categories.messages + output }, estimatedTotal: usage.estimatedTotal + output };
  }
  if (hasUnloadedContext(session)) return validContextUsage(usage) && (usage.estimatedTotal > 0 || (usage.reportedTotal ?? 0) > 0)
    ? { ...usage, pendingHistory: true } : undefined;
  const history = sessionHistory(session.messages, session.memory);
  const memoryText = sessionReplayMemory(session.messages, session.memory)?.text;
  if (memoryText?.trim()) history.unshift({ role: 'user', content: memoryText });
  if (!history.length) return validContextUsage(usage) ? usage : undefined;
  const retained = measureContextUsage(history, []);
  const overhead = validContextUsage(usage) && usage.overhead;
  const known = overhead && CONTEXT_CATEGORIES.every(category => Number.isSafeInteger(overhead[category]) && overhead[category] >= 0);
  if (known) for (const category of CONTEXT_CATEGORIES) retained.categories[category] += overhead[category];
  const toolBreakdown = known && validContextUsage(usage) && usage.toolBreakdown
    ? { ...retained.toolBreakdown!, definitions: usage.toolBreakdown.definitions } : undefined;
  return { ...retained, toolBreakdown, overhead: known ? overhead : undefined, source: known ? 'retained-history' : 'saved-history',
    ...(known && validContextUsage(usage) && usage.nativeTools ? { nativeTools: usage.nativeTools } : {}),
    ...(validContextUsage(usage) && usage.target ? { target: usage.target, calibration: contextCalibrationRatio(usage),
      ...(usage.recoveryInputBudget ? { recoveryInputBudget: usage.recoveryInputBudget } : {}),
      ...(usage.rejection ? { rejection: usage.rejection } : {}) } : {}),
    estimatedTotal: CONTEXT_CATEGORIES.reduce((total, category) => total + retained.categories[category], 0) };
}

export function recordedSessionUsage(messages: readonly import('../data/types').Message[]) {
  return messages.reduce((total, message) => ({
    input: total.input + safeUsageCount(message.usage?.inputTokens),
    output: total.output + safeUsageCount(message.usage?.outputTokens),
    estimated: total.estimated || message.usage?.estimated === true,
  }), { input: 0, output: 0, estimated: false });
}

export type RecordedSessionUsage = ReturnType<typeof recordedSessionUsage>;

function safeUsageCount(count: number | undefined): number {
  return Number.isSafeInteger(count) && count! >= 0 ? count! : 0;
}

export function sessionUsageSnapshot(session: Pick<Session, 'messages' | 'recordedUsage'>): RecordedSessionUsage {
  const saved = session.recordedUsage;
  return saved && Number.isSafeInteger(saved.input) && saved.input >= 0
    && Number.isSafeInteger(saved.output) && saved.output >= 0 && typeof saved.estimated === 'boolean'
    ? saved : recordedSessionUsage(session.messages);
}

export function appendRecordedSessionUsage(session: Pick<Session, 'messages' | 'recordedUsage'>,
  usage: import('../data/types').MessageUsage | undefined): RecordedSessionUsage {
  const previous = sessionUsageSnapshot(session);
  return { input: previous.input + safeUsageCount(usage?.inputTokens),
    output: previous.output + safeUsageCount(usage?.outputTokens), estimated: previous.estimated || usage?.estimated === true };
}
