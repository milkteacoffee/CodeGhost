import { CONTEXT_CATEGORIES, contextUsageTotal, validContextUsage, type ContextUsage } from './contextUsage';
import { contextCalibrationRatio } from './contextCalibration';
import type { MessageUsage } from '../data/types';

export interface IdeContextUsage {
  usedTokens: number; estimated: boolean; providerId?: string; model?: string; limitTokens?: number;
  snapshot?: ContextUsage; cacheUsage?: MessageUsage; basis?: 'request' | 'retained-history';
}
const count = (value: number | undefined): value is number => Number.isSafeInteger(value) && value! >= 0;

/** 只复制数值用量，缓存分母和分子未知时不补零，也不传递其他响应字段。 */
export function projectContextCacheUsage(usage?: Partial<MessageUsage>): MessageUsage | undefined {
  if (!usage || !count(usage.inputTokens) || !count(usage.outputTokens)) return;
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    ...(count(usage.cacheReadTokens) ? { cacheReadTokens: usage.cacheReadTokens } : {}),
    ...(count(usage.cacheWriteTokens) ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
    ...(usage.estimated === true ? { estimated: true } : {}) };
}

/** 分类与PC共用计量；只传纯计数和状态，绝不附带提示词、消息原文或端点凭据。 */
export function projectIdeContextUsage(usage: ContextUsage | undefined, options: {
  basis: 'request' | 'retained-history'; limitTokens?: number; cacheUsage?: MessageUsage;
}): IdeContextUsage | undefined {
  if (!validContextUsage(usage)) return;
  const overhead = usage.overhead && CONTEXT_CATEGORIES.every(category => count(usage.overhead?.[category]))
    ? Object.fromEntries(CONTEXT_CATEGORIES.map(category => [category, usage.overhead![category]])) as ContextUsage['categories'] : undefined;
  const snapshot: ContextUsage = { categories: Object.fromEntries(CONTEXT_CATEGORIES.map(category => [category, usage.categories[category]])) as ContextUsage['categories'],
    estimatedTotal: usage.estimatedTotal, containsMedia: Boolean(usage.containsMedia), calibration: contextCalibrationRatio(usage),
    ...(usage.reportedTotal === undefined ? {} : { reportedTotal: usage.reportedTotal }),
    ...(count(usage.observedAt) ? { observedAt: usage.observedAt } : {}),
    ...(usage.source ? { source: usage.source } : {}), ...(usage.pendingHistory ? { pendingHistory: true } : {}),
    ...(overhead ? { overhead } : {}) };
  const usedTokens = contextUsageTotal(snapshot);
  if (!count(usedTokens)) return;
  return { usedTokens, estimated: snapshot.reportedTotal === undefined,
    providerId: usage.target?.providerId, model: usage.target?.model, basis: options.basis, snapshot,
    ...(count(options.limitTokens) && options.limitTokens > 0 ? { limitTokens: options.limitTokens } : {}),
    cacheUsage: projectContextCacheUsage(options.cacheUsage) };
}
