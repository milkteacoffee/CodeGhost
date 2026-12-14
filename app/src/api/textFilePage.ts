import { invoke } from '@tauri-apps/api/core';

export interface TextPageRequest { offset: number; revision?: string; encoding?: string; maxCharacters?: number; maxLines?: number }
export interface TextFilePage { text: string; offset: number; next: number | null; totalBytes: number; revision: string;
  end?: number; encoding?: string; encodingGuessed?: boolean; windowApplied?: boolean }
export type TextPageLoader = (request: TextPageRequest) => Promise<TextFilePage>;
export interface TaskPageRequest extends TextPageRequest { runId: string; path: string; side: 'before' | 'current' }

/** 当前正文与差异比较独立读取，每次仅返回一个有界文本页。 */
export const readTextFilePage = (workspacePath: string, path: string, request: TextPageRequest) =>
  invoke<TextFilePage>('read_file_page', { workspacePath, path, request });
export const readTaskFilePage = (workspacePath: string, request: TaskPageRequest) =>
  invoke<TextFilePage>('read_task_file_page', { workspacePath, request });

/** 拒绝损坏、错位或无进展回执，避免翻页死循环或混入另一文件。 */
export function validateTextPage(value: TextFilePage, request: TextPageRequest): TextFilePage {
  if (!value || typeof value.text !== 'string' || value.text.length > 32 * 1024 || value.offset !== request.offset
    || !Number.isSafeInteger(value.offset) || value.offset < 0
    || !Number.isSafeInteger(value.totalBytes) || value.totalBytes < value.offset || !/^[a-f0-9]{64}$/.test(value.revision)
    || request.revision !== undefined && request.revision !== value.revision
    || value.next !== null && (!Number.isSafeInteger(value.next) || value.next <= value.offset || value.next > value.totalBytes)) {
    throw new Error('文件分页回执无效，请重新打开');
  }
  const byteLength = new TextEncoder().encode(value.text).length;
  if (byteLength > 32 * 1024) throw new Error('文件分页超过单帧字节上限，请重新打开');
  const end = value.end ?? value.offset + byteLength;
  if (!Number.isSafeInteger(end) || end < value.offset || end > value.totalBytes || end - value.offset > 32 * 1024 + 3
    || end === value.offset && end < value.totalBytes
    || value.encoding !== undefined && !['UTF-8', 'UTF-16LE', 'UTF-16BE', 'GBK', 'gb18030', 'Big5', 'Shift_JIS', 'windows-1252'].includes(value.encoding)
    || value.encoding !== undefined && value.end === undefined
    || value.next !== null && value.next !== end || value.next === null && end !== value.totalBytes) {
    throw new Error('文件分页字节范围不一致，请重新打开');
  }
  return value;
}
