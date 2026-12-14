import { invoke } from '@tauri-apps/api/core';
import type { Message, Session } from '../data/types';
import type { HistoryReference, HistorySearchResult } from './historyTypes';

export interface HistoryPageItem { position: number; message: Message; digest: string }
export interface HistoryText {
  sourceId: string; content: string; offset: number; totalChars: number;
  nextOffset?: number | null; trust: string;
}
export function historyRequest<T>(operation: string, args: Record<string, unknown>): Promise<T> {
  return invoke<T>('history_request', { operation, args });
}

export function validHistoryReference(value: unknown): value is HistoryReference {
  const ref = value as HistoryReference | undefined;
  return !!ref && typeof ref.sessionId === 'string' && !!ref.sessionId
    && typeof ref.page === 'string' && /^[a-f0-9]{64}$/.test(ref.page)
    && typeof ref.digest === 'string' && /^[a-f0-9]{64}$/.test(ref.digest)
    && Number.isSafeInteger(ref.index) && ref.index >= 0 && ref.index < 64
    && Number.isSafeInteger(ref.position) && ref.position >= ref.index
    && (ref.checkpoint === undefined || typeof ref.checkpoint === 'boolean');
}

/** 只按宿主选中的项目/会话展开一页；来源失效时保留占位，不用空正文覆盖历史。 */
export async function loadHistoryPage(session: Session, ref: HistoryReference, signal?: AbortSignal): Promise<HistoryPageItem[]> {
  if (!validHistoryReference(ref) || ref.sessionId !== session.id) throw new Error('历史引用不属于当前会话');
  signal?.throwIfAborted();
  const result = await historyRequest<{ items: HistoryPageItem[] }>('page', {
    workspacePath: session.workspacePath || '', sessionId: session.id, page: ref.page,
  });
  signal?.throwIfAborted();
  if (!Array.isArray(result.items) || result.items.length > 64
    || result.items[ref.index]?.position !== ref.position || result.items[ref.index]?.digest !== ref.digest
    || result.items.some((item, index) => !Number.isSafeInteger(item.position) || item.position !== ref.position - ref.index + index
      || !/^[a-f0-9]{64}$/.test(item.digest) || !item.message || item.message.historyRef)) {
    throw new Error('历史页面与保存的来源不一致，未替换原记录');
  }
  return result.items;
}

/** 异步页面到达时只替换仍指向同一正文的位置，保留期间新增或编辑的消息。 */
export function mergeHistoryPage(session: Session, ref: HistoryReference, items: HistoryPageItem[]): Message[] {
  return session.messages.map((message, position) => {
    const current = message.historyRef;
    if (!current || current.sessionId !== ref.sessionId || current.page !== ref.page) return message;
    const item = items.find(candidate => candidate.position === position && candidate.digest === current.digest);
    if (!item) throw new Error('历史页位置或内容已变化，请重新加载');
    return item.message;
  });
}

export function searchHistory(workspacePath: string, sessionId: string, query: string,
  options: { scope?: 'session' | 'project'; limit?: number; cursor?: string } = {}): Promise<HistorySearchResult> {
  return historyRequest('search', { workspacePath, sessionId, query, ...options });
}
export function readHistorySource(workspacePath: string, sessionId: string, sourceId: string, offset = 0): Promise<HistoryText> {
  return historyRequest('read', { workspacePath, sessionId, sourceId, offset });
}
