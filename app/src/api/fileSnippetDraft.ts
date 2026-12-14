import type { FileSnippetReference } from './fileSnippetReference';

export interface DraftFileSnippet { reference: FileSnippetReference; serialized: string }
export interface FileSnippetDraft { text: string; snippets: DraftFileSnippet[] }

const SNIPPET_HEADER = /^文件片段：("(?:\\.|[^"\\\r\n])*")（(当前文件|修改前文件|差异选区)([^\r\n]*)）\r?\n(`{3,})\r?\n/gm;

function snippetPath(value: string): string | undefined {
  try {
    const path: unknown = JSON.parse(value);
    return typeof path === 'string' && path && !/[\r\n\0]/.test(path) ? path : undefined;
  } catch { return undefined; /* 未完成或损坏的引用保留原输入，不折叠。 */ }
}

function snippetMetadata(path: string, source: string, position: string, text: string): FileSnippetReference {
  const lines = /(?:本页)?行 (\d+)–(\d+)/.exec(position);
  const page = /第 (\d+) 页/.exec(position), offset = /页面起始字节 (\d+)/.exec(position);
  const revision = /读取修订 ([^·]+?)(?: ·|$)/.exec(position);
  return { binding: '', path, text, side: source === '修改前文件' ? 'before' : source === '差异选区' ? 'diff' : 'current',
    ...(lines ? { startLine: Number(lines[1]), endLine: Number(lines[2]) } : {}),
    ...(page ? { page: Number(page[1]) } : {}), ...(offset ? { offset: Number(offset[1]) } : {}),
    ...(revision ? { revision: revision[1] } : {}) };
}

/** 投影已有引用格式，存储和发送仍使用完整原文；不完整围栏保留为可编辑文字。 */
export function splitFileSnippetDraft(value: string): FileSnippetDraft {
  const snippets: DraftFileSnippet[] = [], parts: string[] = [];
  const headers = new RegExp(SNIPPET_HEADER);
  let cursor = 0, header: RegExpExecArray | null;
  while ((header = headers.exec(value)) !== null) {
    const body = headers.lastIndex;
    const closing = new RegExp('^' + header[4] + '\\r?$(?:\\n|$)', 'gm');
    closing.lastIndex = body;
    const end = closing.exec(value);
    if (!end) { continue; }
    const path = snippetPath(header[1]);
    if (!path) { continue; }
    const text = value.slice(body, end.index).replace(/\r?\n$/, '');
    if (!text.trim()) { continue; }
    parts.push(value.slice(cursor, header.index).replace(/\r?\n\r?\n$/, ''));
    snippets.push({ reference: snippetMetadata(path, header[2], header[3], text),
      serialized: value.slice(header.index, closing.lastIndex) });
    cursor = closing.lastIndex; headers.lastIndex = cursor;
  }
  if (!snippets.length) { return { text: value, snippets }; }
  parts.push(value.slice(cursor));
  return { text: parts.filter(part => part.length > 0).join('\n\n'), snippets };
}

/** 可见文字编辑与删除只改变对应胶囊；代码、修订及页内坐标不重新读取或改写。 */
export function joinFileSnippetDraft(text: string, snippets: readonly DraftFileSnippet[]): string {
  if (!snippets.length) { return text; }
  return text + (text ? '\n\n' : '') + snippets.map(item => item.serialized.replace(/\r?\n$/, '')).join('\n\n\n') + '\n';
}
