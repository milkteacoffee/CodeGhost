import { readFile, readFileIdentity } from './fs';
import { fileEncoding } from './fileEncoding';
import { retryFileRead } from './fileReadRetry';
import { fileReadWindow } from './toolOutput';
import { readTextFilePage, validateTextPage, type TextPageLoader } from './textFilePage';
import type { NativeExecutionMode } from '../data/types';

const MODEL_PAGE_CHARS = 10_000;
const MODEL_PAGE_LINES = 200;
interface ReadContext { workspacePath?: string; signal?: AbortSignal; executionMode?: NativeExecutionMode }

/** 保留小文件既有行窗口；超过整读上限后改用本地有界字节页，不抬高模型上下文预算。 */
export async function readAgentFile(args: Record<string, unknown>, context: ReadContext,
  reader?: typeof readFile, pageLoader?: TextPageLoader): Promise<ReturnType<typeof fileReadWindow>> {
  const path = args.path;
  if (typeof path !== 'string' || !path.trim()) throw new Error('读取文件需要有效路径');
  const encoding=fileEncoding(args.encoding);
  context.signal?.throwIfAborted();
  if (args.byte_offset !== undefined || args.revision !== undefined) return readPage(args, context, pageLoader);
  try {
    const report = await retryFileRead(() => reader
      ? reader(path,context.workspacePath,context.executionMode,encoding).then(text=>({text,text_identity:undefined}))
      : readFileIdentity(path,context.workspacePath,context.executionMode,encoding),context.signal);
    context.signal?.throwIfAborted();
    const window=fileReadWindow(report.text,args);
    if (typeof window==='string') return report.text_identity?{path,text:window,text_identity:report.text_identity}:window;
    const next=window.next_read;
    return {...window,...(report.text_identity?{text_identity:report.text_identity}:{}),
      ...(next && typeof next==='object' && encoding?{next_read:{...next,encoding}}:{})};
  } catch (error) {
    context.signal?.throwIfAborted();
    if (!(error instanceof Error) || !/文件超过 2 MiB 读取上限|读取期间文件增长并超过 2 MiB 上限/.test(error.message)) throw error;
    if ((args.start_line ?? 1) !== 1 || (args.start_column ?? 1) !== 1) {
      throw new Error('大文件请使用 read_file(path, byte_offset: 0)，并按 next_read 的字节偏移与修订继续读取；不会把行号误作字节。');
    }
    if (args.line_count !== undefined && (!Number.isInteger(args.line_count) || (args.line_count as number) < 1 || (args.line_count as number) > 500)) {
      throw new Error('line_count 必须是1–500的整数');
    }
    return readPage({ path, byte_offset: 0, ...(encoding?{encoding}:{}) }, context, pageLoader, Math.min(Number(args.line_count ?? MODEL_PAGE_LINES), MODEL_PAGE_LINES));
  }
}

async function readPage(args: Record<string, unknown>, context: ReadContext, supplied?: TextPageLoader, lineLimit = MODEL_PAGE_LINES) {
  const offset = args.byte_offset ?? 0, revision = args.revision;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > Number.MAX_SAFE_INTEGER
    || revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))
    || offset !== 0 && revision === undefined
    || ['start_line', 'line_count', 'start_column'].some(key => args[key] !== undefined)) {
    throw new Error('字节分页参数无效；续页须提供 revision，不能与行列参数混用');
  }
  if (!context.workspacePath?.trim()) throw new Error('大文件分页需要明确的授权工作区');
  const encoding=fileEncoding(args.encoding)??'auto';
  const request = { offset: offset as number, revision: revision as string | undefined, encoding, maxCharacters:MODEL_PAGE_CHARS,maxLines:lineLimit };
  const load = supplied ?? (page => readTextFilePage(context.workspacePath!, String(args.path), page));
  const page = validateTextPage(await load(request), request); context.signal?.throwIfAborted();
  if (page.windowApplied) {
    if (page.end===undefined || page.text.length>MODEL_PAGE_CHARS || (page.text.match(/\n/g)?.length??0)>lineLimit) throw new Error('运行时未遵守Agent页预算');
    return {path:args.path,text:page.text,byte_offset:page.offset,total_bytes:page.totalBytes,encoding:page.encoding,encoding_guessed:page.encodingGuessed,
      truncated:page.next!==null,next_read:page.next===null?null:{path:args.path,byte_offset:page.next,revision:page.revision,encoding},
      note:'本次为有界解码片段；next_read使用原文件字节位置，修订只保护只读一致性，不授权写入。'};
  }
  const pageBytes = new TextEncoder().encode(page.text).length;
  const sourcePrefix = (page.end ?? page.offset + pageBytes) - page.offset - pageBytes;
  if (page.encoding !== undefined && page.encoding !== 'UTF-8'
    || sourcePrefix !== 0 && !(page.offset === 0 && sourcePrefix === 3)) {
    throw new Error('Agent 字节分页仅支持 UTF-8；其他编码请使用只读文件预览，不生成不准确的续读位置');
  }
  let end = Math.min(page.text.length, MODEL_PAGE_CHARS);
  if (end < page.text.length && /[\uD800-\uDBFF]/.test(page.text[end - 1])) end--;
  const candidate = page.text.slice(0, end);
  const lines = [...candidate.matchAll(/\n/g)];
  if (lines.length >= lineLimit) end = lines[lineLimit - 1].index! + 1;
  const text = page.text.slice(0, end);
  const next = page.offset + sourcePrefix + new TextEncoder().encode(text).length;
  return { path: args.path, text, byte_offset: page.offset, total_bytes: page.totalBytes,
    truncated: next < page.totalBytes,
    next_read: next < page.totalBytes ? { path: args.path, byte_offset: next, revision: page.revision } : null,
    note: '本次为有界UTF-8字节片段，不代表完整文件；按next_read继续读取。修订只保护只读一致性，不授权写入。' };
}
