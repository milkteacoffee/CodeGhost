import type { Session } from '../data/types';
import type { ContextUsage } from './contextUsage';
import type { ContextTarget } from './contextCalibration';
import { providerRequestIssue } from './providerRequestError';
import { sessionReplayMemory } from './sessionHistory';

/** 只记录拒绝时的本地估算，不把它伪装成供应商真实Token数或模型窗口。 */
export interface ContextRejection {
  observedAt: number;
  estimatedInputTokens: number;
  maxOutputTokens?: number;
  maxContextTokens?: number;
}

export const CONTEXT_RECOVERY_RETAIN_SHARE = 0.8;
const rejectedErrors = new WeakMap<Error, ContextUsage>();

export function sameContextTarget(left: ContextTarget | undefined, right: ContextTarget): boolean {
  return !!left && left.providerId === right.providerId && left.model === right.model
    && left.protocol === right.protocol && left.endpoint === right.endpoint;
}

export function rememberRejectedContextError(error: unknown, usage: ContextUsage): void {
  if (error instanceof Error) rejectedErrors.set(error, usage);
}

export function rejectedContextForError(error: unknown): ContextUsage | undefined {
  return error instanceof Error ? rejectedErrors.get(error) : undefined;
}

export function validContextRejection(value: ContextRejection | undefined): value is ContextRejection {
  return !!value && Number.isSafeInteger(value.observedAt) && value.observedAt >= 0
    && Number.isSafeInteger(value.estimatedInputTokens) && value.estimatedInputTokens > 0
    && (value.maxOutputTokens === undefined || Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0)
    && (value.maxContextTokens === undefined || Number.isSafeInteger(value.maxContextTokens) && value.maxContextTokens > 0);
}

export function isContextWindowRejection(error: unknown): boolean {
  return providerRequestIssue(error instanceof Error ? error.message : typeof error === 'string' ? error : '') === 'request_context';
}

export function withRejectedContextUsage(usage: ContextUsage, maxOutputTokens: number, maxContextTokens?: number): ContextUsage {
  const rejection = { observedAt: Date.now(), estimatedInputTokens: usage.estimatedTotal, maxOutputTokens,
    ...(Number.isSafeInteger(maxContextTokens) && maxContextTokens! > 0 ? { maxContextTokens } : {}) };
  return { ...usage, rejection, recoveryInputBudget: Math.min(usage.recoveryInputBudget ?? Infinity,
    rejectedContextInputBudget(rejection)) };
}

/** 保持既有整理后80%留存目标，只对上游明确拒绝后的恢复生效。 */
export function rejectedContextInputBudget(rejection: ContextRejection): number {
  return Math.max(1, Math.floor(rejection.estimatedInputTokens * CONTEXT_RECOVERY_RETAIN_SHARE));
}

/** 兼容旧版未写拒绝标记的会话；成功、切换连接和拒绝后的手动整理均不会误触发。 */
export function rejectedSessionContext(session: Pick<Session, 'messages' | 'memory' | 'contextUsage'>,
  target: ContextTarget): ContextUsage | undefined {
  const usage = session.contextUsage;
  if (!usage || !sameContextTarget(usage.target, target)) return;
  const last = session.messages.findLast(message => ['text', 'agent', 'done', 'error'].includes(message.t));
  if (last?.t !== 'error' || !validContextRejection(usage.rejection) && !isContextWindowRejection(last.text)) return;
  const observedAt = usage.rejection?.observedAt ?? usage.observedAt;
  if (!Number.isSafeInteger(observedAt) || observedAt! < 0 || usage.estimatedTotal <= 0) return;
  const memory = sessionReplayMemory(session.messages, session.memory);
  if ((memory?.coveredMessages ?? 0) > 0 && Date.parse(memory?.updatedAt ?? '') >= observedAt!) return;
  if (validContextRejection(usage.rejection)) return usage;
  const rejection = { observedAt: observedAt!, estimatedInputTokens: usage.estimatedTotal };
  return { ...usage, rejection, recoveryInputBudget: rejectedContextInputBudget(rejection) };
}
