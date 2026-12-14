import { invoke } from '@tauri-apps/api/core';
import { providerById } from '../data/providers';
import { getBailianPlanBaseUrl, isBailianPlanApiKey, isTauri } from './keyring';
import { buildModelEndpoint, isSafeModelBaseUrl, normalizeModelBaseUrl } from './providerConfig';
import type { ModelCapabilities, ModelProtocol } from './providerConfig';
import { isLocalModelProvider, localModelBaseUrl } from './localModelServices';
import {requestGeminiCatalog} from './geminiCatalog';

export const CATALOG_DEBOUNCE_MS = 1000;
export const CATALOG_TIMEOUT_MS = 22000;

export interface ModelCatalogDraft {
  providerId: string;
  apiKey: string;
  baseUrl: string;
  insecureHttpOrigin?: string;
  protocol: ModelProtocol;
  headers: Record<string, string>;
}

export interface ModelCatalogEntry {
  id: string;
  capabilities: ModelCapabilities;
}

export interface ModelCatalogRequest extends ModelCatalogDraft {
  directoryProviderId: string;
}

export type CatalogPreparation = { ready: true; request: ModelCatalogRequest }
  | { ready: false; message: string };
export type ModelCatalogState = { phase: 'waiting' | 'loading' | 'ready' | 'error';
  message: string; count?: number; error?: unknown };

export function modelBaseUrlInput(value: string, insecureHttpOrigin = ''): { value: string; error: string } {
  const input = value.trim();
  if (!input) { return { value: '', error: '' }; }
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;
  const hostname = /^[^\s/:?#@]+(?:\.[^\s/:?#@]+)+(?::\d+)?(?:\/|$)/;
  const explicitScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(input);
  const normalized = explicitScheme ? input : loopback.test(input) ? `http://${input}`
    : hostname.test(input) ? `https://${input}` : input;
  if (isSafeModelBaseUrl(normalized, insecureHttpOrigin)) { return { value: normalized, error: '' }; }
  const origin = modelHttpConsentOrigin(normalized);
  if (origin) { return { value: normalized, error: '请勾选下方「允许 HTTP 明文连接」后继续' }; }
  return { value: input, error: '请填写 HTTP / HTTPS 地址；远程 HTTP 需确认明文传输，地址不能含账号、查询参数或片段。' };
}

export function modelHttpConsentOrigin(value: string): string {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && isSafeModelBaseUrl(url.href, url.origin) ? url.origin : '';
  } catch { return ''; }
}

export function prepareModelCatalog(draft: ModelCatalogDraft): CatalogPreparation {
  const provider = providerById(draft.providerId);
  const apiKey = draft.apiKey.trim();
  const local = isLocalModelProvider(draft.providerId);
  if (local && !localModelBaseUrl(draft.providerId, draft.baseUrl)) return { ready: false, message: '请填写本机回环地址及兼容接口路径' };
  if (!apiKey && !local) { return { ready: false, message: '填写密钥后自动获取模型' }; }
  if (isBailianPlanApiKey(apiKey) && provider.id !== 'qwen') {
    return { ready: false, message: '百炼套餐密钥请在阿里云百炼中配置' };
  }
  const input = modelBaseUrlInput(draft.baseUrl, draft.insecureHttpOrigin);
  if (input.error) { return { ready: false, message: input.error }; }
  const workspaceKey = provider.id === 'qwen' && apiKey.toLowerCase().startsWith('sk-ws-');
  if (!input.value && (provider.type === 'relay' || workspaceKey)) {
    return { ready: false, message: '填写接口地址后自动获取模型' };
  }
  const fallback = provider.id === 'qwen' ? getBailianPlanBaseUrl(apiKey) : '';
  const baseUrl = normalizeModelBaseUrl(local ? localModelBaseUrl(draft.providerId, input.value)
    : input.value || fallback || provider.base || '', draft.protocol);
  if (/\/apps\/anthropic(?:\/v1)?$/.test(baseUrl)) {
    return { ready: false, message: '此接口不提供模型目录，可手动添加模型或切换 OpenAI 兼容协议' };
  }
  if (workspaceKey && baseUrl === 'https://dashscope.aliyuncs.com/compatible-mode/v1') {
    return { ready: false, message: '请填写控制台提供的专属业务空间地址' };
  }
  if (!buildModelEndpoint(baseUrl, draft.protocol, draft.insecureHttpOrigin)) {
    return { ready: false, message: '接口地址与连接协议不匹配，请检查连接选项' };
  }
  if (Object.entries(draft.headers).some(([key, value]) => !key.trim() || !value.trim()
    || /[\r\n]/.test(key + value))) {
    return { ready: false, message: '请完整填写请求头，且不能包含换行' };
  }
  return { ready: true, request: { ...draft, apiKey,
    baseUrl: draft.protocol === 'anthropic' && !baseUrl.endsWith('/v1') ? `${baseUrl}/v1` : baseUrl,
    directoryProviderId: draft.protocol === 'anthropic' ? 'anthropic' : draft.providerId } };
}

export async function requestModelCatalog(request: ModelCatalogRequest): Promise<ModelCatalogEntry[]> {
  if (!isTauri()) {
    throw new Error('PLATFORM_NOT_TAURI: 模型目录请求需要 CodeGhost 桌面桥接');
  }
  if(request.protocol==='gemini')return requestGeminiCatalog(request);
  return invoke<ModelCatalogEntry[]>('discover_model_catalog', {
    providerId: request.directoryProviderId, apiKey: request.apiKey, baseUrl: request.baseUrl,
    insecureHttpOrigin: request.insecureHttpOrigin || null,
    headers: Object.entries(request.headers).map(([key, value]) => `${key}: ${value}`),
  });
}

export function modelCatalogDraftIdentity(draft: ModelCatalogDraft | null): string {
  return JSON.stringify(draft && { ...draft, headers: Object.entries(draft.headers).sort(([left], [right]) =>
    left.localeCompare(right)) });
}

export function createModelCatalogDiscovery(options: {
  onState: (state: ModelCatalogState, draft: ModelCatalogDraft | null) => void;
  onCatalog: (entries: ModelCatalogEntry[], draft: ModelCatalogDraft) => void;
  request?: (request: ModelCatalogRequest) => Promise<ModelCatalogEntry[]>;
  debounceMs?: number; timeoutMs?: number;
}) {
  let current: ModelCatalogDraft | null = null;
  let identity = '';
  let revision = 0;
  let disposed = false;
  let loading = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const deadlines = new Set<ReturnType<typeof setTimeout>>();
  const request = options.request ?? requestModelCatalog;
  const clearDebounce = () => { clearTimeout(debounce); debounce = undefined; };
  const emit = (state: ModelCatalogState) => options.onState(state, current);
  const run = async (prepared: ModelCatalogRequest, draft: ModelCatalogDraft, token: number) => {
    loading = true;
    emit({ phase: 'loading', message: '正在获取模型…' });
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('CATALOG_TIMEOUT: 模型目录请求超时')),
          options.timeoutMs ?? CATALOG_TIMEOUT_MS);
        deadlines.add(deadline);
      });
      const entries = await Promise.race([Promise.resolve().then(() => request(prepared)), timeout]);
      if (disposed || token !== revision) { return; }
      if (!entries.length) { throw new Error('CATALOG_EMPTY: 供应商返回空模型目录'); }
      options.onCatalog(entries, draft);
      emit({ phase: 'ready', message: `已获取 ${entries.length} 个模型`, count: entries.length });
    } catch (error) {
      if (!disposed && token === revision) {
        emit({ phase: 'error', message: '获取失败，可重试或手动添加', error });
      }
    } finally {
      clearTimeout(deadline);
      if (deadline) { deadlines.delete(deadline); }
      if (token === revision) { loading = false; }
    }
  };
  const schedule = (immediate: boolean) => {
    clearDebounce();
    if (!current) { emit({ phase: 'waiting', message: '正在读取连接配置…' }); return; }
    const prepared = prepareModelCatalog(current);
    if (!prepared.ready) { emit({ phase: 'waiting', message: prepared.message }); return; }
    const draft = current;
    const token = revision;
    if (immediate) { void run(prepared.request, draft, token); return; }
    emit({ phase: 'waiting', message: '即将自动获取模型…' });
    debounce = setTimeout(() => { debounce = undefined; void run(prepared.request, draft, token); },
      options.debounceMs ?? CATALOG_DEBOUNCE_MS);
  };
  return {
    update(draft: ModelCatalogDraft | null) {
      if (disposed) { return; }
      const nextIdentity = modelCatalogDraftIdentity(draft);
      if (nextIdentity === identity) { return; }
      identity = nextIdentity; current = draft; revision += 1; loading = false;
      schedule(false);
    },
    refresh() {
      if (!disposed && !loading) { revision += 1; schedule(true); }
    },
    dispose() {
      disposed = true; revision += 1; clearDebounce();
      for (const deadline of deadlines) { clearTimeout(deadline); }
      deadlines.clear();
    },
  };
}
