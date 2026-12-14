import { invoke } from '@tauri-apps/api/core';
import { splitFileSnippetDraft, joinFileSnippetDraft } from './fileSnippetDraft';

export interface LocalFileEntry { name: string; path: string; directory: boolean; bytes?: number }
export interface LocalDirectory { path: string; token?: string; root?: string; omitted: boolean; entries: LocalFileEntry[] }
export interface LocalFilePreview { path: string; kind: 'text' | 'image' | 'document'; content: string; truncated?: boolean }
export const LOCAL_FILE_REFERENCE_EVENT = 'codeghost:local-file-reference';
export interface LocalFileReference { sessionId: string; path: string; accepted?: boolean }
export const browseLocalFiles = <T,>(request: Record<string, unknown>) => invoke<T>('local_file_browser', { request });

/** 只转换可见路径，不将清理后的字符串传回原生授权接口。 */
export function displayLocalPath(path: string): string {
  return path.startsWith('\\\\?\\UNC\\') ? '\\\\' + path.slice(8) : path.startsWith('\\\\?\\') ? path.slice(4) : path;
}

/** IDE传入的授权项目相对路径补齐展示根目录；此转换不提供文件访问授权。 */
export function resolveLocalReferencePath(path: string, workspace = ''): string {
  if (!workspace || /^(?:[a-z]:[\\/]|[\\/])/i.test(path)) return path;
  const separator = workspace.includes('\\') ? '\\' : '/';
  return workspace.replace(/[\\/]+$/, '') + separator + path;
}

/** 只添加路径本身；界面渲染为文件引用，不向模型追加解释性前缀。 */
export function appendLocalFileReference(draft: string, path: string): string {
  const displayed = displayLocalPath(path);
  const snippets = splitFileSnippetDraft(draft);
  const current = splitFileReferences(snippets.text);
  if (current.paths.includes(displayed)) return draft;
  return joinFileSnippetDraft(joinFileReferences(current.text, [...current.paths, displayed]), snippets.snippets);
}

/** 兼容旧路径行，只识别独占一行的显式JSON路径，不从正文猜测文件访问权限。 */
export function splitFileReferences(value: string): { text: string; paths: string[] } {
  const paths: string[] = [], lines: string[] = [];
  for (const line of value.split('\n')) {
    const raw = line.trim().replace(/^引用本地路径：\s*/, '');
    try {
      const path: unknown = raw.startsWith('"') ? JSON.parse(raw) : undefined;
      if (typeof path === 'string' && path.length <= 4096 && /[\\/]/.test(path) && !/[\r\n\0]/.test(path)) {
        if (!paths.includes(path)) paths.push(path); continue;
      }
    } catch { /* 不完整的普通输入保留原文。 */ }
    lines.push(line);
  }
  return { text: paths.length ? lines.join('\n').replace(/\n$/, '') : value, paths };
}

export function joinFileReferences(text: string, paths: readonly string[]): string {
  return paths.length ? text + (text ? '\n' : '') + paths.map(path => JSON.stringify(path)).join('\n') + '\n' : text;
}
