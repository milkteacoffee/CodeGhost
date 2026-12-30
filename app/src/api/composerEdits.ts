import type { AttachmentData } from './attachments';
import type { Message } from '../data/types';

export interface ComposerSnapshot {
  draft: string;
  attachments?: AttachmentData[];
  references?: NonNullable<Message['references']>;
  extras?: readonly unknown[];
}

export interface ComposerEditHistory extends ComposerSnapshot {
  revision?: number | string;
  resetWhileLoading?: boolean;
  restore: (next: ComposerSnapshot) => void;
}

export interface Selection { start: number; end: number }
interface Entry extends ComposerSnapshot, Selection {}
const sameList = (a?: readonly unknown[], b?: readonly unknown[]) =>
  a === b || (a?.length === b?.length && a?.every((item, i) => item === b?.[i]));
const sameResources = (a: ComposerSnapshot, b: ComposerSnapshot) =>
  sameList(a.attachments, b.attachments) && sameList(a.references, b.references) && sameList(a.extras, b.extras);

// 只保留数据，不保留包含组件状态和执行上下文的回调。附件按不可变引用共享。
function entry({ draft, attachments, references, extras }: ComposerSnapshot, { start, end }: Selection): Entry {
  return { draft, attachments, references, extras, start, end };
}

/** 限制会话内存占用。文本按 UTF-16 估算，已移除的附件按独立对象计量。 */
function trim(entries: Entry[], current: Entry) {
  let size = 0;
  const retained = new Set<unknown>([...(current.attachments ?? []), ...(current.extras ?? []), ...(current.references ?? [])]);
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    size += item.draft.length * 2;
    for (const resource of [...(item.attachments ?? []), ...(item.references ?? []), ...(item.extras ?? [])]) {
      if (!resource || retained.has(resource)) continue;
      retained.add(resource);
      const data = resource as Partial<AttachmentData> & { text?: string };
      size += (data.content?.length ?? 0) + (data.text?.length ?? 0) * 2 + (data.preview?.length ?? 0);
      for (const frame of data.frames ?? []) size += frame.content.length;
    }
    if (entries.length - i > 80 || (size > 56 * 1024 * 1024 && i < entries.length - 1)) {
      entries.splice(0, i + 1);
      break;
    }
  }
}

/** 同一提交内的文字、引用和附件只产生一步，连续键入可以合并，选区变化会结束合并。 */
export class ComposerEdits {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private current: Entry;
  private group = '';
  private savedAt = 0;

  constructor(snapshot: ComposerSnapshot, selection: Selection) {
    this.current = entry(snapshot, selection);
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  breakGroup() { this.group = ''; }
  select({ start, end }: Selection) {
    if (this.current.start !== start || this.current.end !== end) this.breakGroup();
    this.current.start = start;
    this.current.end = end;
  }
  record(snapshot: ComposerSnapshot, selection: Selection, inputType = '', now = Date.now()) {
    const same = sameResources(this.current, snapshot);
    if (same && this.current.draft === snapshot.draft) return;
    const next = entry(snapshot, selection);
    const group = same && ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward'].includes(inputType)
      ? inputType : '';
    if (!group || this.group !== group || (group !== 'insertCompositionText' && now - this.savedAt > 750)) {
      this.past.push(this.current);
      trim(this.past, next);
    }
    this.current = next;
    this.future = [];
    this.group = group;
    this.savedAt = now;
  }
  move(redo: boolean): Entry | undefined {
    const from = redo ? this.future : this.past;
    const to = redo ? this.past : this.future;
    const next = from.pop();
    if (!next) return;
    to.push(this.current);
    trim(to, next);
    this.current = next;
    this.breakGroup();
    return next;
  }
}
