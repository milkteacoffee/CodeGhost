import type { Session } from '../data/types';
import { compactSavedSession } from './sessionCompact';
import { serializeSessionStorage } from './sessionPersistence';
import { readPersistentItem, compareExchangePersistentItem } from './persistentKv';
import type { TaskUsageBudget } from './taskUsageBudget';

/** 压缩使用桌面同一算法；仅在整份存储仍等于请求前快照时提交。冲突不重放付费请求。 */
export async function compactNativeSession(session: Session, options: {
  providerId: string; model: string; apiKey: string; focus: string; signal?: AbortSignal;
  taskUsageBudget?: TaskUsageBudget;
}): Promise<{ session: Session; droppedCount: number }> {
  const key = 'codeghost.sessions';
  const before = await readPersistentItem(key);
  if (!before) throw new Error('会话存储不存在，已停止压缩');
  const saved = JSON.parse(before) as { work?: Session[] };
  if (!Array.isArray(saved.work)) throw new Error('会话存储格式无效，已停止压缩');
  const matches = saved.work.filter(item => item.id === session.id);
  if (matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(session)) {
    throw new Error('会话已变化，已停止压缩，请重新加载');
  }
  options.signal?.throwIfAborted();
  const result = await compactSavedSession(session, options);
  options.signal?.throwIfAborted();
  if (!result.memory) return { session, droppedCount: 0 };
  const next = { ...session, memory: result.memory, contextEpoch: result.contextEpoch, turnCount: session.turnCount ?? result.memory.turnAt,
    updatedAt: new Date().toISOString() };
  const work = saved.work.map(item => item.id === session.id ? next : item);
  const committed = await compareExchangePersistentItem(key, before, serializeSessionStorage({ ...saved, work }));
  if (!committed.swapped) throw new Error('压缩期间会话存储已变化，摘要未覆盖新内容；本次摘要请求可能已计费');
  return { session: next, droppedCount: result.foldedCount };
}
