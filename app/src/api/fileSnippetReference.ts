export const FILE_SNIPPET_REFERENCE_EVENT = 'codeghost:file-snippet-reference';
export const MAX_FILE_SNIPPET_CHARACTERS = 32_768;

export interface FileSnippetReference {
  binding: string;
  path: string;
  text: string;
  side: 'current' | 'before' | 'diff';
  page?: number;
  offset?: number;
  revision?: string;
  startLine?: number;
  endLine?: number;
  accepted?: boolean;
}

/** 只表示当前输入归属；引用不会授予文件权限，也不会自动提交请求。 */
export const fileComposerBinding = (session: string, workspace = '', mode = '') => JSON.stringify([mode, session, workspace]);

/** 保留选区原文，以足够长的围栏防止源代码中的反引号提前结束引用。 */
export function formatFileSnippet(reference: FileSnippetReference): string {
  if (!reference.path || /[\r\n\0]/.test(reference.path) || !reference.text.trim()) throw new Error('请选择文件中的代码片段');
  if (reference.text.length > MAX_FILE_SNIPPET_CHARACTERS) throw new Error('片段过长，请缩小选区后引用');
  const source = reference.side === 'before' ? '修改前文件' : reference.side === 'diff' ? '差异选区' : '当前文件';
  const position = [source, reference.page ? `第 ${reference.page} 页` : '',
    reference.startLine ? `${reference.page ? '本页' : ''}行 ${reference.startLine}–${reference.endLine ?? reference.startLine}` : '',
    reference.offset !== undefined ? `页面起始字节 ${reference.offset}` : '',
    reference.revision ? `读取修订 ${reference.revision}` : ''].filter(Boolean).join(' · ');
  const backticks = Math.max(2, ...Array.from(reference.text.matchAll(/`+/g), item => item[0].length));
  const fence = '`'.repeat(backticks + 1);
  return `文件片段：${JSON.stringify(reference.path)}（${position}）\n${fence}\n${reference.text}\n${fence}`;
}

/** 追加用户明确选择的片段，不改原草稿，不从引用推断自动执行授权。 */
export function appendFileSnippet(draft: string, reference: FileSnippetReference): string {
  return draft + (draft ? '\n\n' : '') + formatFileSnippet(reference) + '\n';
}
