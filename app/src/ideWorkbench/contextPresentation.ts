import { contextUsageTotal, sessionContextUsage, validContextUsage } from '../api/contextUsage';
import type { IdeContextUsage } from '../api/ideContextUsage';

export interface ContextRuntime { active: boolean; startedAt?: number; streamText?: string }

/** 不重算已分页的历史；实时输出增量使用PC同一函数，已保留快照不重复追加。 */
export function ideContextView(context?: IdeContextUsage, runtime?: ContextRuntime) {
  const raw = context?.snapshot;
  const startedAt = runtime?.startedAt;
  const validStart = Number.isFinite(startedAt) && Math.abs(startedAt!) <= 8640000000000000;
  const snapshot = validContextUsage(raw) ? context?.basis === 'request' && runtime?.active
    ? sessionContextUsage(raw, { messages: [] }, { active: true,
      startedAt: validStart ? new Date(startedAt!).toISOString() : undefined, streamText: runtime.streamText }) : raw : undefined;
  return { snapshot, total: snapshot ? contextUsageTotal(snapshot)
    : Number.isSafeInteger(context?.usedTokens) && context!.usedTokens >= 0 ? context!.usedTokens : undefined };
}

/** 新请求尚无缓存回执时保留最近一轮；历史/终态快照有权清除旧值。 */
export function mergeIdeContextUsage(previous: IdeContextUsage | undefined, next: IdeContextUsage | undefined) {
  return next?.basis === 'request' && !next.cacheUsage ? { ...next, cacheUsage: previous?.cacheUsage } : next;
}
