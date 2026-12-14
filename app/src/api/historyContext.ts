import type { Session } from '../data/types';
import { loadHistoryPage, mergeHistoryPage } from './historyStore';
import { contextCheckpointIndex, messageHistory, replayStart } from './sessionHistory';
import { buildSessionMemory, mechanicalFold, messageMemoryRecords, MEMORY_MAX_CHARS } from './sessionMemory';
import { estimateConversationTokens } from './agentContextWindow';

/** 逐页恢复预算内的活动正文；超预算时只留交接与来源，不追加模型请求。 */
export async function restoreHistoryContext(session: Session, signal?: AbortSignal, historyBudget = 12_000): Promise<Session> {
  if (!session.messages.some(message => message.historyRef)) return session;
  let next = session;
  let start = replayStart(next.messages, next.memory);
  let checkpoint = next.messages.findLastIndex(message => message.historyRef?.checkpoint);
  checkpoint = Math.max(checkpoint, contextCheckpointIndex(next.messages));
  if (checkpoint >= start) {
    // 先找回检查点原文；元数据只能定位，不能代替宿主标记校验。
    const ref = next.messages[checkpoint].historyRef;
    if (ref) next = { ...next, messages: mergeHistoryPage(next, ref, await loadHistoryPage(next, ref, signal)) };
    if (contextCheckpointIndex(next.messages) !== checkpoint) throw new Error('历史检查点校验失败，未发送请求');
    start = checkpoint;
  } else {
    const archived = next.messages.slice(start).filter(message => message.historyRef);
    if (archived.length) {
      let text = next.memory?.text;
      let count = 0;
      const boundary = next.messages.findLastIndex(message => message.historyRef) + 1;
      let retained = [...next.messages];
      let tokens = estimateConversationTokens(next.messages.slice(boundary).flatMap(messageHistory));
      let overflow = tokens > historyBudget;
      for (let position = start; position < boundary; position++) {
        signal?.throwIfAborted();
        const message = next.messages[position];
        if (!message.historyRef) {
          text = mechanicalFold(text, messageMemoryRecords(message));
          tokens += estimateConversationTokens(messageHistory(message));
          if (tokens > historyBudget) { overflow = true; retained = []; }
          count++;
          continue;
        }
        const items = await loadHistoryPage(next, message.historyRef, signal);
        for (const item of items) {
          if (item.position < position || item.position >= boundary) continue;
          text = mechanicalFold(text, messageMemoryRecords(item.message));
          tokens += estimateConversationTokens(messageHistory(item.message));
          if (tokens > historyBudget) { overflow = true; retained = []; }
          if (!overflow) retained[item.position] = item.message;
          count++;
        }
        position = Math.min(boundary - 1, items.at(-1)!.position);
      }
      if (!overflow) return { ...next, messages: retained };
      if (!text?.trim() || boundary <= start) throw new Error('旧历史未能形成交接记忆，未发送请求');
      const note = `分页恢复：原${count}条历史已逐页读取；交接仅保留有界摘录，省略内容仍可用search_history/read_history检索，不能视为不存在或已完成。\n`;
      next = { ...next, memory: { ...buildSessionMemory(next.memory, note + text.slice(-Math.max(0, MEMORY_MAX_CHARS - note.length)),
        next.turnCount ?? next.messages.filter(message => message.t === 'user').length, count, true),
        coveredMessages: boundary, throughMessageId: next.messages[boundary - 1].id, windowReset: true } };
      start = boundary;
    }
  }
  // 检查点之后的原生工具配对必须完整恢复；已经退出窗口的历史不重新回放。
  const task = next.messages.slice(replayStart(next.messages, next.memory), start).findLastIndex(message => message.t === 'user');
  const taskAt = task < 0 ? -1 : replayStart(next.messages, next.memory) + task;
  const needed = new Set(next.messages.flatMap((message, position) => message.historyRef && (position >= start || position === taskAt)
    ? [message.historyRef.page] : []));
  for (const page of needed) {
    const ref = next.messages.find(message => message.historyRef?.page === page)!.historyRef!;
    next = { ...next, messages: mergeHistoryPage(next, ref, await loadHistoryPage(next, ref, signal)) };
  }
  signal?.throwIfAborted();
  return next;
}

/** 导出/跨项目复制显式展开完整原文，超过既有迁移限额时拒绝而不输出占位符。 */
export async function materializeHistory(session: Session, signal?: AbortSignal, maxChars = 4 * 1024 * 1024): Promise<Session> {
  let next = session;
  let chars = JSON.stringify(session).length;
  for (const page of new Set(session.messages.flatMap(message => message.historyRef ? [message.historyRef.page] : []))) {
    const ref = session.messages.find(message => message.historyRef?.page === page)!.historyRef!;
    const items = await loadHistoryPage(session, ref, signal);
    chars += JSON.stringify(items).length;
    if (chars > maxChars) throw new Error('完整会话超过当前迁移上限；原文仍保留，可用历史检索按页读取');
    next = { ...next, messages: mergeHistoryPage(next, ref, items) };
  }
  return next;
}
