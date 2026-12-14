import { readFile } from './fs';
import { fileEncoding } from './fileEncoding';
import type { NativeExecutionMode } from '../data/types';
import { readAgentFile } from './agentFileRead';
import { fileReadWindow } from './toolOutput';
import type { ToolDefinition } from './toolSchemas';

export const MAX_BATCH_READ_FILES = 8;
export const BATCH_READ_CONCURRENCY = 4;
export interface FileReadRequest { path: string; start_line?: number; line_count?: number; start_column?: number; byte_offset?: number; revision?: string; encoding?: string }
export interface BatchReadEntry {
  path: string; success: boolean; result?: ReturnType<typeof fileReadWindow>; error?: string;
}

export const BATCH_FILE_READ_TOOL: ToolDefinition = {
  name: 'read_files',
  description: '一次批量读取1–8个当前工作区文本文件，每项可指定encoding，最多4并发；按请求顺序返回正文、编码身份、错误和next_read。超过2MiB自动转有界源字节页，按next_read续读，不能与行列参数混用。推测编码不授权写入。部分失败保留其他结果；目录先list_dir，不递归扫整个项目，不可据片段声称全项目已读。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['files'], properties: {
    files: { type: 'array', minItems: 1, maxItems: MAX_BATCH_READ_FILES, items: {
      type: 'object', additionalProperties: false, required: ['path'], properties: {
        path: { type: 'string', minLength: 1, maxLength: 512, description: '相对当前工作区的文件路径，不是目录' },
        start_line: { type: 'integer', minimum: 1, maximum: 10000000 },
        line_count: { type: 'integer', minimum: 1, maximum: 500 },
        start_column: { type: 'integer', minimum: 1, maximum: 100000000 },
        byte_offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        encoding: { type:'string',description:'可选的显式文件编码；旧编码推测只读，修改前须确认编码' },
      },
    } },
  } },
};

export function parseBatchReadFiles(args: Record<string, unknown>): FileReadRequest[] {
  const files = args.files;
  if (Object.keys(args).some(key => key !== 'files') || !Array.isArray(files) || !files.length || files.length > MAX_BATCH_READ_FILES) {
    throw new Error('read_files 需要 files 数组，一次1–8个文件；不会静默丢弃多余文件。');
  }
  return files.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.path !== 'string'
      || !entry.path.trim() || entry.path.length > 512 || entry.path.includes('\0')
      || Object.keys(entry).some(key => !['path', 'start_line', 'line_count', 'start_column', 'byte_offset', 'revision', 'encoding'].includes(key))) {
      throw new Error('files 每项必须是带有效 path 的读取参数对象，路径最长512字符。');
    }
    const request: FileReadRequest = { path: entry.path };
    const encoding=fileEncoding(entry.encoding);
    if (encoding!==undefined) request.encoding=encoding;
    if (entry.byte_offset !== undefined || entry.revision !== undefined) {
      if (!Number.isSafeInteger(entry.byte_offset) || entry.byte_offset < 0
        || entry.byte_offset > 0 && entry.revision === undefined
        || entry.revision !== undefined && (typeof entry.revision !== 'string' || !/^[a-f0-9]{64}$/.test(entry.revision))
        || ['start_line', 'line_count', 'start_column'].some(key => entry[key] !== undefined)) {
        throw new Error('批量字节分页无效，续页须提供revision，且不能混用行列参数');
      }
      request.byte_offset = entry.byte_offset;
      if (entry.revision !== undefined) request.revision = entry.revision;
    }
    for (const [key, maximum] of [['start_line', 10000000], ['line_count', 500], ['start_column', 100000000]] as const) {
      const value = entry[key];
      if (value !== undefined) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
          throw new Error(`${key} 必须是1–${maximum}的整数；本批尚未读取。`);
        }
        request[key] = value;
      }
    }
    return request;
  });
}

export async function readFilesTool(args: Record<string, unknown>, context: { workspacePath?: string; signal?: AbortSignal; executionMode?: NativeExecutionMode },
  reader?: typeof readFile) {
  context.signal?.throwIfAborted();
  const files = parseBatchReadFiles(args);
  const workspacePath = context.workspacePath;
  if (!workspacePath?.trim()) { throw new Error('批量读取需要明确的工作区，不使用默认目录。'); }
  const readContext = { workspacePath, executionMode: context.executionMode, signal: context.signal };
  const entries: BatchReadEntry[] = new Array(files.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      context.signal?.throwIfAborted();
      const index = cursor++;
      const request = files[index];
      try {
        const content = await readAgentFile({ ...request }, readContext, reader);
        context.signal?.throwIfAborted();
        entries[index] = { path: request.path, success: true, result: content };
      } catch (error) {
        context.signal?.throwIfAborted();
        entries[index] = { path: request.path, success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(BATCH_READ_CONCURRENCY, files.length) }, worker));
  const rejected = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
  if (rejected) throw rejected.reason;
  context.signal?.throwIfAborted();
  const failed = entries.filter(entry => !entry.success).length;
  const result = { requested: files.length, succeeded: files.length - failed, failed, files: entries,
    note: '按请求顺序返回，每个文件独立校验。失败文件未被读取；窗口截断按该文件next_read续读。只代表本批文件，不代表整个项目已读完。' };
  return { success: failed === 0, result, ...(failed ? { error: `批量读取${failed}个文件失败，已保留其余${result.succeeded}个文件的结果；请按逐文件错误修正路径或范围。` } : {}) };
}
