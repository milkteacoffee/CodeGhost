import type { Message, Session } from '../data/types';
import { sanitizeSessionStorage } from './sessionPersistence';
import type { HistoryReference } from './historyTypes';
import { conversationTurnRanges, latestConversationTurnRange } from '../lib/conversationBlocks';

export const HISTORY_VIEW_PAGE_LIMIT = 2;
export const HISTORY_TURN_MESSAGE_LIMIT = 64 * HISTORY_VIEW_PAGE_LIMIT;
export const HISTORY_VIEW_CHARACTER_LIMIT = 48_000;

export interface HistoryContinuation {
  reference: HistoryReference;
  turnStart: number;
  turnEnd: number;
  remainingMessages: number;
  sameTurn: boolean;
}

/** 续读最近的未展开来源；位置仍属于原轮次，超预算不声称该轮已完整常驻。 */
export function historyContinuation(messages: Message[], before = messages.length): HistoryContinuation | undefined {
  const position = messages.findLastIndex((message, index) => index < before && message.historyRef);
  if (position < 0) return;
  const range = conversationTurnRanges(messages).find(range => position >= range.start && position < range.end)!;
  return { reference: messages[position].historyRef!, turnStart: range.start, turnEnd: range.end,
    remainingMessages: messages.slice(range.start, range.end).filter(message => message.historyRef).length,
    sameTurn: messages.slice(position + 1, range.end).some(message => !message.historyRef) };
}

function protectedLatestTurn(messages: Message[]): { start: number; end: number } | undefined {
  const range = latestConversationTurnRange(messages);
  if (!range?.complete || !['user', 'activity'].includes(messages[range.start].t)
    || range.end - range.start > HISTORY_TURN_MESSAGE_LIMIT) return;
  const latest = messages.slice(range.start, range.end);
  if (JSON.stringify(latest).length > HISTORY_VIEW_CHARACTER_LIMIT) return;
  return range;
}

export const HISTORY_SAVED_EVENT = 'codeghost:history-saved';
interface ArchivedSession { id: string; workspacePath?: string | null; items: Array<{ position: number; message: Message }> }
export interface HistoryPagingNotice {
  submitted: { work?: Session[]; code?: Session[] }; archived: ArchivedSession[];
}
const viewed = new Map<string, string[]>();

/** 仅保留用户最近主动展开的两页；任务恢复读取不会让全历史常驻。 */
export function pinViewedHistoryPage(ref: HistoryReference): void {
  const pages = viewed.get(ref.sessionId) ?? [];
  viewed.delete(ref.sessionId);
  viewed.set(ref.sessionId, [...pages.filter(page => page !== ref.page), ref.page].slice(-2));
  if (viewed.size > 64) viewed.delete(viewed.keys().next().value!);
}

/** 只归档仍与本次成功提交完全相同的正文，期间编辑/追加的消息不会被回执覆盖。 */
export function pageSavedSession(current: Session, submitted: Session | undefined, archived: ArchivedSession): Session {
  if (!submitted || current.id !== archived.id || (current.workspacePath || '') !== (archived.workspacePath || '')
    || current.status === 'run' || current.streamText) return current;
  const protectedTurn = protectedLatestTurn(current.messages);
  const protectedPages = new Set(archived.items.filter(item => protectedTurn
    && item.position >= protectedTurn.start && item.position < protectedTurn.end).map(item => item.message.historyRef?.page).filter(Boolean));
  const availablePages = Math.max(0, HISTORY_VIEW_PAGE_LIMIT - protectedPages.size);
  const viewedPages = availablePages ? viewed.get(current.id)?.slice(-availablePages) : [];
  const candidates = archived.items.filter(item => item.message.historyRef
    && !(protectedTurn && item.position >= protectedTurn.start && item.position < protectedTurn.end)
    && !viewedPages?.includes(item.message.historyRef.page)
    && JSON.stringify(current.messages[item.position]) !== JSON.stringify(item.message));
  if (!candidates.length) return current;
  const saved = sanitizeSessionStorage({ work: [current] }).work[0];
  const messages = [...current.messages];
  let changed = false;
  for (const item of candidates) {
    if (!messages[item.position] || !submitted.messages[item.position]
      || JSON.stringify(saved.messages[item.position]) !== JSON.stringify(submitted.messages[item.position])) continue;
    messages[item.position] = item.message;
    changed = true;
  }
  return changed ? { ...current, messages } : current;
}

export function applyHistoryPaging(sessions: { work: Session[]; code?: Session[] }, notice: HistoryPagingNotice) {
  const apply = (mode: 'work' | 'code') => (sessions[mode] ?? []).map(session => {
    const archived = notice.archived.find(item => item.id === session.id);
    return archived ? pageSavedSession(session, notice.submitted[mode]?.find(item => item.id === session.id), archived) : session;
  });
  return { work: apply('work'), ...(sessions.code ? { code: apply('code') } : {}) };
}

export function historyPagingNotice(raw: string, receipt: unknown): HistoryPagingNotice | undefined {
  const archived = (receipt as { archived?: unknown })?.archived;
  if (!Array.isArray(archived) || !archived.length) return;
  return { submitted: JSON.parse(raw), archived };
}
