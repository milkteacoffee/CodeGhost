import { validateTextPage, type TextPageLoader } from './textFilePage';

export const MAX_MARKDOWN_PREVIEW_BYTES = 8 * 1024 * 1024;

/** Keep ordinary documents intact. Split long ones at blank lines outside fences. */
export function markdownPages(text: string): string[] {
  if (text.length < 65536) return [text];
  const pages: string[] = [];
  let start = 0, fence = '', boundary = 0;
  for (const line of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const end = line.index + line[0].length;
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line[0]);
    if (mark && !fence && !(mark[1][0] === '`' && mark[2].includes('`'))) fence = mark[1];
    else if (mark && fence && mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
    if (fence) continue;
    if (!line[0].trim()) boundary = end;
    if (end - start >= 24576 && end < text.length) {
      const cut = boundary > start + 12288 ? boundary : end - start >= 49152 ? end : start;
      if (cut > start) { pages.push(text.slice(start, cut)); start = cut; }
    }
  }
  pages.push(text.slice(start));
  return pages;
}
const OFFICE_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'pdf']);

/** 图片路径相对当前文档归一化，但不能越过用户所选根目录或转为外部地址。 */
export function previewResourcePath(documentPath: string, source: string): string {
  let decoded: string;
  try { decoded = decodeURIComponent(source); } catch { throw new Error('图片路径编码无效'); }
  if (!decoded || /^[\\/]|^[a-z][\w+.-]*:/i.test(decoded) || /[?#]/.test(decoded)
    || Array.from(decoded).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error('只支持所选目录内的相对图片路径');
  const parts = documentPath.replaceAll('\\', '/').split('/').slice(0, -1);
  for (const part of decoded.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) throw new Error('图片路径超出所选目录'); parts.pop(); }
    else parts.push(part);
  }
  return parts.join('/');
}

/** 文件类型只控制展示，不授权文件访问或推测未知二进制格式。 */
export function previewFileType(path: string): 'markdown' | 'html' | 'document' | 'text' {
  const extension = path.split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? '';
  return ['md', 'markdown', 'mdown', 'mkd'].includes(extension) ? 'markdown'
    : ['html', 'htm'].includes(extension) ? 'html' : OFFICE_EXTENSIONS.has(extension) ? 'document' : 'text';
}

/** 完整排版采用同一修订的有界分页；超限交还源码分页，不展示伪完整文档。 */
export async function loadMarkdownPreview(load: TextPageLoader, signal?: AbortSignal, onFirstPage?: (text: string) => void): Promise<{ text?: string; tooLarge: boolean }> {
  let offset = 0, revision: string | undefined;
  const parts: string[] = [];
  for (;;) {
    signal?.throwIfAborted();
    const request = { offset, revision };
    const page = validateTextPage(await load(request), request);
    signal?.throwIfAborted();
    if (page.totalBytes > MAX_MARKDOWN_PREVIEW_BYTES) return { tooLarge: true };
    if (!offset && page.next !== null) onFirstPage?.(page.text);
    parts.push(page.text); revision = page.revision;
    if (page.next === null) return { text: parts.join(''), tooLarge: false };
    offset = page.next;
  }
}
