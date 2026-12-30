import { validWishLimits, type WishLimits } from './wish';
import { validateAttachments, type AttachmentData } from './attachments';
import type { ExecMode, Message } from '../data/types';

export const MAX_PENDING_TASKS = 200;
export const MAX_PENDING_CONTENT_BYTES = 128 * 1024 * 1024;

// 仅在内存中绑定本次排队的选择。重启恢复的任务需明确继续。
export interface PendingModelRoute { providerId: string; model: string }
export function samePendingModel(bound: PendingModelRoute | undefined, current: PendingModelRoute): boolean {
  return Boolean(bound && bound.providerId === current.providerId && bound.model === current.model);
}

export interface PendingTask {
  id: string;
  text: string;
  time: string;
  workspacePath: string;
  executionMode: ExecMode;
  wish?: WishLimits;
  attachments: AttachmentData[];
  references: NonNullable<Message['references']>;
  paused: boolean;
}

export function pendingTaskLimit(tasks: readonly PendingTask[], incoming: Pick<PendingTask, 'text' | 'attachments'>): string {
  if (tasks.length >= MAX_PENDING_TASKS) { return '当前会话最多排列200条未执行任务，请先处理或删除部分任务；输入已保留'; }
  const bytes = (item: Pick<PendingTask, 'text' | 'attachments'>) => item.text.length * 2
    + item.attachments.reduce((total, attachment) => total + JSON.stringify(attachment).length * 2, 0);
  if (tasks.reduce((total, task) => total + bytes(task), bytes(incoming)) > MAX_PENDING_CONTENT_BYTES) {
    return '待执行任务及附件已达到128MiB本地存储保护上限，请先处理部分任务；输入已保留';
  }
  return '';
}

export function nextPendingTask<T extends { paused: boolean; starting?: boolean }>(
  items: readonly T[], owner: (item: T) => string, busy: (key: string) => boolean,
): T | undefined {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.paused) { continue; }
    const key = owner(item);
    if (seen.has(key)) { continue; }
    seen.add(key);
    if (!item.starting && !busy(key)) { return item; }
  }
  return undefined;
}

export function movePendingTask<T extends { id: string; starting?: boolean }>(
  items: readonly T[], id: string, targetId: string,
): T[] {
  const source = items.findIndex(item => item.id === id);
  const target = items.findIndex(item => item.id === targetId);
  if (source < 0 || target < 0 || source === target || items[source].starting || items[target].starting) {
    return [...items];
  }
  const next = [...items];
  const [item] = next.splice(source, 1);
  next.splice(target, 0, item);
  return next;
}

export function restorePendingTasks(value: unknown): PendingTask[] {
  if (!Array.isArray(value)) { return []; }
  const ids = new Set<string>();
  return value.filter((item): item is PendingTask => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id
      || ids.has(item.id) || typeof item.text !== 'string' || typeof item.workspacePath !== 'string'
      || typeof item.time !== 'string' || !Array.isArray(item.attachments) || !Array.isArray(item.references)
      || (item.wish !== undefined && (!validWishLimits(item.wish) || !item.text.trim()))
      || !['fullauto', 'autoedit', 'plan'].includes(item.executionMode)) { return false; }
    try { validateAttachments(item.attachments); } catch { return false; }
    if (item.references.some((reference: unknown) => !reference || typeof reference !== 'object'
      || typeof (reference as { text?: unknown }).text !== 'string')) { return false; }
    ids.add(item.id);
    return true;
  }).slice(0, MAX_PENDING_TASKS).map(item => ({ ...item, paused: true }));
}
