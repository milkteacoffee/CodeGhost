import { nativeProviderFetch } from './curlTransport';
import { isLocalOllamaModel, ollamaOrigin } from './ollamaEndpoint';

export const OLLAMA_PRESETS = [
  { id: 'qwen2.5-coder:7b', name: 'Qwen2.5 Coder 7B', parametersB: 7, diskGB: 4.7, memoryGiB: 8, use: '代码生成、重构' },
  { id: 'qwen3.5:9b', name: 'Qwen3.5 9B', parametersB: 9, diskGB: 6.6, memoryGiB: 12, use: '代码问答、工具调用' },
  { id: 'qwen2.5:1.5b', name: 'Qwen2.5 1.5B', parametersB: 1.5, diskGB: 1.0, memoryGiB: 3, use: '基础算法、中文注释' },
  { id: 'qwen2.5:3b', name: 'Qwen2.5 3B', parametersB: 3, diskGB: 1.9, memoryGiB: 5, use: '代码说明、文本整理' },
  { id: 'llama3.2:3b', name: 'Llama 3.2 3B', parametersB: 3, diskGB: 2.0, memoryGiB: 5, use: '英文注释、简短摘要' },
] as const;
export type OllamaPreset = (typeof OLLAMA_PRESETS)[number];

// Ollama Hub names use an optional namespace. A registry URL or cloud tag would
// select a different destination or inference backend.
export function normalizeOllamaPullId(value: string): string {
  const name = value.trim();
  const id = name.includes(':') ? name : name + ':latest';
  return isLocalOllamaModel(id) && id.split('/').length <= 2 ? id : '';
}

export interface InstalledOllamaModel {
  id: string;
  size: number;
  parameters: string;
}

export interface OllamaProgress {
  phase: '准备' | '下载中' | '校验并保存';
  fraction?: number;
}

type LocalTransport = typeof nativeProviderFetch;
type JsonRow = Record<string, unknown>;
const shortRequest = 8_000;
const pullTimeout = 2 * 60 * 60_000;
const maxFrame = 1024 * 1024;

function record(value: unknown): JsonRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ollama 响应格式不正确。');
  return value as JsonRow;
}

function localModel(row: JsonRow) {
  return !row.remote_model && !row.remote_host && !row.remoteModel && !row.remoteHost;
}

function ollamaError(value: unknown): Error {
  const detail = typeof value === 'string' ? value.toLowerCase() : '';
  if (/manifest.*(?:does not exist|not found)|name unknown/.test(detail)) {
    return new Error('Ollama 模型库中找不到该模型，请核对名称和标签。');
  }
  if (/no space left|not enough space|disk full/.test(detail)) {
    return new Error('Ollama 模型存储目录的磁盘空间不足。');
  }
  if (/more system memory|not enough (?:system )?memory|out of memory/.test(detail)) {
    return new Error('Ollama 可用内存不足，请释放内存后再加载。');
  }
  if (/timeout|timed out|connection refused|connection reset|no such host|unexpected eof/.test(detail)) {
    return new Error('Ollama 请求中断，请检查网络后重试。');
  }
  return new Error('Ollama 未完成操作，请查看本机服务状态。');
}

async function* jsonRows(response: Response, limit: number): AsyncGenerator<JsonRow> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Ollama 请求失败（HTTP ' + response.status + '）。');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let frame = '';
  let count = 0;
  let completed = false;
  try {
    while (true) {
      const chunk = await reader.read();
      frame += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      const lines = frame.split('\n');
      frame = lines.pop() ?? '';
      if (chunk.done && frame.trim()) lines.push(frame);
      if (frame.length > maxFrame) throw new Error('Ollama 响应超过读取上限。');
      for (const line of lines) {
        if (!line.trim()) continue;
        if (line.length > maxFrame || ++count > limit) throw new Error('Ollama 响应超过读取上限。');
        let row: JsonRow;
        try { row = record(JSON.parse(line)); }
        catch { throw new Error('Ollama 响应格式不正确。'); }
        if (row.error) throw ollamaError(row.error);
        yield row;
      }
      if (chunk.done) { completed = true; break; }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function createOllamaClient(address: string, transport: LocalTransport = nativeProviderFetch) {
  const origin = ollamaOrigin(address);
  if (!origin) throw new Error('请输入本机 Ollama 地址，例如 http://127.0.0.1:11434。');

  async function request(path: string, signal?: AbortSignal, body?: JsonRow, timeoutMs = shortRequest) {
    try {
      return await transport(origin + path, {
        signal, method: body ? 'POST' : 'GET', redirect: 'error',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      }, { insecureHttpOrigin: origin, connectTimeoutMs: 3000, timeoutMs });
    } catch {
      if (signal?.aborted) signal.throwIfAborted();
      throw new Error('无法连接本机 Ollama。请启动 Ollama 并核对端口。');
    }
  }

  async function single(path: string, signal?: AbortSignal, body?: JsonRow, timeout = shortRequest) {
    const rows = [];
    for await (const row of jsonRows(await request(path, signal, body, timeout), 1)) rows.push(row);
    if (!rows.length) throw new Error('Ollama 返回空响应。');
    return rows[0];
  }

  async function describe(id: string, signal?: AbortSignal, timeout?: number) {
    if (!isLocalOllamaModel(id)) throw new Error('请选择本机已安装模型。');
    const details = await single('/api/show', signal, { model: id }, timeout);
    if (!localModel(details) || !details.details) throw new Error('该模型未通过 Ollama 本地模型检查。');
    const capabilities = Array.isArray(details.capabilities) ? details.capabilities : undefined;
    return {
      completion: capabilities?.includes('completion'),
      tools: capabilities?.includes('tools') ?? false,
      vision: capabilities?.includes('vision') ?? false,
    };
  }

  return {
    origin,
    async supportsCompletion(id: string, signal?: AbortSignal) {
      return (await describe(id, signal, 3000)).completion;
    },
    async list(signal?: AbortSignal): Promise<InstalledOllamaModel[]> {
      const response = await single('/api/tags', signal);
      if (!Array.isArray(response.models)) throw new Error('无法读取 Ollama 已安装模型。');
      const installed = new Map<string, InstalledOllamaModel>();
      for (const item of response.models) {
        if (!item || typeof item !== 'object' || !localModel(item)) continue;
        const id = item.name ?? item.model;
        if (!isLocalOllamaModel(id) || !Number.isSafeInteger(item.size) || item.size <= 0) continue;
        installed.set(id, { id, size: item.size,
          parameters: typeof item.details?.parameter_size === 'string' ? item.details.parameter_size.slice(0, 24) : '' });
        if (installed.size >= 200) break;
      }
      return [...installed.values()];
    },
    async load(id: string, signal?: AbortSignal) {
      const { completion, tools, vision } = await describe(id, signal);
      if (completion === false) throw new Error('该模型不支持对话生成。');
      const result = await single('/api/generate', signal, { model: id, stream: false, keep_alive: '5m' }, 240_000);
      if (result.done !== true) throw new Error('Ollama 尚未确认模型加载完成。');
      return { tools, vision };
    },
    async pull(model: string, onProgress: (progress: OllamaProgress) => void, signal?: AbortSignal) {
      const id = normalizeOllamaPullId(model);
      if (!id) throw new Error('请输入 Ollama 模型库中的名称或标签。');
      const layers = new Map<string, { total: number; completed: number }>();
      let succeeded = false;
      for await (const row of jsonRows(await request('/api/pull', signal, { model: id, stream: true }, pullTimeout), 80_000)) {
        if (row.status === 'success') { succeeded = true; continue; }
        if (typeof row.digest === 'string' && /^sha256:[a-f0-9]{12,64}$/i.test(row.digest)
          && typeof row.total === 'number' && Number.isSafeInteger(row.total) && row.total > 0) {
          if (layers.size >= 128 && !layers.has(row.digest)) throw new Error('Ollama 下载进度超过读取上限。');
          const completed = typeof row.completed === 'number' && Number.isFinite(row.completed)
            ? Math.max(0, Math.min(row.total, row.completed)) : 0;
          layers.set(row.digest, { completed, total: row.total });
          const sizes = [...layers.values()].reduce((sum, layer) => ({
            total: sum.total + layer.total, completed: sum.completed + layer.completed,
          }), { total: 0, completed: 0 });
          onProgress({ phase: '下载中', fraction: Math.min(0.99, sizes.completed / sizes.total) });
        } else {
          onProgress({ phase: layers.size ? '校验并保存' : '准备' });
        }
      }
      if (!succeeded) throw new Error('下载连接已结束，Ollama 尚未确认完成。');
    },
  };
}
