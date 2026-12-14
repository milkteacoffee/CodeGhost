import { isTauri } from './keyring';
import { Channel } from '@tauri-apps/api/core';
import { failoverTuning } from './failoverTuning';
import { getProviderOverride, readProviderStore } from './providerConfigStore';

interface CurlProviderResponse {
  status: number;
  statusText: string;
  body: string;
}

interface CurlProviderRequest {
  insecureHttpOrigin?: string;
  connectTimeoutMs: number;
  responseHeaderTimeoutMs: number;
  bodyBase64?: string;
  timeoutMs?: number;
  requestId: string;
  url: string;
  method: string;
  headers: Array<[string, string]>;
  body: string;
}

function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) throw new Error('NOT_IN_TAURI');
  return fn(command, args) as Promise<T>;
}

function requestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `curl_${crypto.randomUUID().replaceAll('-', '')}`;
  }
  return `curl_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
}

function abortError(): Error {
  const error = new Error('Request cancelled');
  error.name = 'AbortError';
  return error;
}

export function approvedHttpTransportOrigin(input: string): string {
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' || url.username || url.password) return '';
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin;
    return Object.keys(readProviderStore().providers).map(getProviderOverride).some(config => config.enabled === true
      && config.insecureHttpOrigin === url.origin && (() => {
        try { return new URL(config.baseUrl || '').origin === url.origin; } catch { return false; }
      })()) ? url.origin : '';
  } catch { return ''; }
}

export function isCurlFallbackEligible(input: string, insecureHttpOrigin = approvedHttpTransportOrigin(input)): boolean {
  return typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent) && nativeTransportEligible(input, insecureHttpOrigin);
}

function nativeTransportEligible(input: string, insecureHttpOrigin: string): boolean {
  if (!isTauri()) return false;
  try {
    const url = new URL(input);
    return !url.username && !url.password && (url.protocol === 'https:'
      || (url.protocol === 'http:' && url.origin === insecureHttpOrigin));
  } catch {
    return false;
  }
}

export function shouldUseNativeProviderTransport(input: string): boolean {
  if (!isTauri()) return false;
  try {
    return new URL(input).protocol === 'http:' || (typeof navigator !== 'undefined' && /Macintosh|Mac OS X/i.test(navigator.userAgent));
  } catch { return false; }
}

interface NativeProviderOptions { insecureHttpOrigin?: string; timeoutMs?: number; connectTimeoutMs?: number }

export function nativeProviderFetch(input: string, init: RequestInit, options: NativeProviderOptions = {}): Promise<Response> {
  return fetchProviderTransport(input, init, { ...options, native: true });
}

/** Endpoints where the Windows WebView-hosted TLS client is known to fail. */
export function shouldPreferCurlTransport(input: string): boolean {
  if (!isCurlFallbackEligible(input)) return false;
  try {
    const hostname = new URL(input).hostname.toLowerCase();
    return hostname === 'dashscope.aliyuncs.com'
      || hostname === 'coding.dashscope.aliyuncs.com'
      || hostname === 'token-plan.cn-beijing.maas.aliyuncs.com';
  } catch {
    return false;
  }
}

/**
 * Windows WebView hosts occasionally fail a TLS handshake that curl.exe can complete.
 * This runs only after the regular Tauri HTTP transport has already failed.
 */
export function curlProviderFetch(input: string, init: RequestInit, insecureHttpOrigin = approvedHttpTransportOrigin(input), timeoutMs?: number): Promise<Response> {
  return fetchProviderTransport(input, init, { insecureHttpOrigin, timeoutMs, native: new URL(input).protocol === 'http:' });
}

async function fetchProviderTransport(input: string, init: RequestInit, options: NativeProviderOptions & { native: boolean }): Promise<Response> {
  const insecureHttpOrigin = options.insecureHttpOrigin ?? approvedHttpTransportOrigin(input);
  if (!(options.native ? nativeTransportEligible(input, insecureHttpOrigin) : isCurlFallbackEligible(input, insecureHttpOrigin))) {
    throw new Error('HTTP_TRANSPORT: native transport unavailable without HTTPS or exact HTTP origin approval');
  }
  if (init.signal?.aborted) throw abortError();
  const plainHttp = new URL(input).protocol === 'http:';
  const headers = new Headers(init.headers);
  let bodyBase64: string | undefined;
  if (init.body != null && typeof init.body !== 'string') {
    if (!options.native && !plainHttp) throw new Error('CURL_TRANSPORT: unsupported request body');
    const serialized = new Response(init.body);
    if (!headers.has('content-type') && serialized.headers.has('content-type')) headers.set('content-type', serialized.headers.get('content-type')!);
    const bytes = new Uint8Array(await serialized.arrayBuffer());
    if (bytes.byteLength > 24 * 1024 * 1024) throw new Error('CURL_TRANSPORT: request body exceeded the safety limit');
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += 32768) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
    bodyBase64 = btoa(chunks.join(''));
  }
  if (init.signal?.aborted) throw abortError();

  const id = requestId();
  const request: CurlProviderRequest = {
    insecureHttpOrigin: insecureHttpOrigin || undefined,
    connectTimeoutMs: options.connectTimeoutMs ?? failoverTuning().connectTimeoutMs,
    responseHeaderTimeoutMs: options.timeoutMs ?? failoverTuning().responseHeaderTimeoutMs,
    bodyBase64, timeoutMs: options.timeoutMs,
    requestId: id,
    url: input,
    method: (init.method ?? 'GET').toUpperCase(),
    headers: [...headers.entries()],
    body: typeof init.body === 'string' ? init.body : '',
  };
  if (options.native || (window.__TAURI_INTERNALS__ && !window.__CODEGHOST_TEST__)) return streamProviderResponse(request, init.signal, options.native);
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void invoke<void>('abort_curl_provider_fetch', { requestId: id }).catch(() => undefined);
  };
  init.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await invoke<CurlProviderResponse>('curl_provider_fetch', { request });
    if (aborted || init.signal?.aborted) throw abortError();
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  } finally {
    init.signal?.removeEventListener('abort', onAbort);
  }
}

function streamProviderResponse(request: CurlProviderRequest, signal: AbortSignal | null | undefined, native: boolean): Promise<Response> {
  const id = request.requestId;
  const abortCommand = native ? 'abort_http_provider_fetch' : 'abort_curl_provider_fetch';
  return new Promise((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let settled = false;
    let headersReceived = false;
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true; cleanup();
      if (headersReceived) controller.error(error); else reject(error);
      void invoke(abortCommand, { requestId: id }).catch(() => undefined);
    };
    const abort = () => fail(abortError());
    const resetTimeout = () => { clearTimeout(timer); timer = setTimeout(() => fail(new Error('STREAM_IDLE_TIMEOUT: 模型连接等待超时，请检查供应商连接。')), request.timeoutMs ?? 90000); };
    const body = new ReadableStream<Uint8Array>({
      start(value) { controller = value; },
      cancel() { if (!settled) { settled = true; cleanup(); void invoke(abortCommand, { requestId: id }).catch(() => undefined); } },
    });
    const onChunk = new Channel<{ kind: 'headers'; status: number; headers?: Array<[string, string]> } | { kind: 'data'; bytes: number[] }>();
    onChunk.onmessage = event => {
      if (settled) return;
      resetTimeout();
      if (event.kind === 'headers') {
        try {
          const response = new Response([204, 205, 304].includes(event.status) ? null : body, { status: event.status, headers: event.headers || { 'content-type': 'text/event-stream; charset=utf-8' } });
          headersReceived = true;
          resolve(response);
        } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      } else { controller.enqueue(new Uint8Array(event.bytes)); }
    };
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => fail(new Error('TRANSPORT_TIMEOUT: 等待供应商响应头超时；请求可能已被上游接收。')), request.responseHeaderTimeoutMs);
    if (signal?.aborted) { abort(); return; }
    void invoke<CurlProviderResponse>(native ? 'http_provider_stream' : 'curl_provider_stream', { request, onChunk }).then(() => {
      if (settled) return;
      settled = true; cleanup();
      if (headersReceived) controller.close(); else reject(new Error('TRANSPORT_NETWORK: missing response headers'));
    }, error => fail(error instanceof Error ? error : new Error(String(error))));
  });
}
