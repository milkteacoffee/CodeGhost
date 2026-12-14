import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { isTauri } from './keyring';

export const SEARCH_REQUEST_TIMEOUT_MS = 15_000;
export const MAX_SEARCH_RESPONSE_BYTES = 262_144;

async function boundedText(response: Response, controller: AbortController): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_SEARCH_RESPONSE_BYTES) {
    controller.abort();
    throw new Error('搜索响应过大，已停止读取');
  }
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const cancelRead = () => { void reader.cancel().catch(() => controller.abort()); };
  controller.signal.addEventListener('abort', cancelRead, { once: true });
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        return text + decoder.decode();
      }
      size += chunk.value.byteLength;
      if (size > MAX_SEARCH_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('搜索响应过大，已停止读取');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    controller.signal.removeEventListener('abort', cancelRead);
    reader.releaseLock();
  }
}

export async function searchJson(url: string, init: RequestInit, signal?: AbortSignal): Promise<{
  ok: boolean; status: number; payload: unknown;
}> {
  if (signal?.aborted) {
    throw new Error('搜索已取消');
  }
  const controller = new AbortController();
  let timedOut = false;
  let stopRequest: (error: Error) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => { stopRequest = reject; });
  const timer = setTimeout(() => {
    timedOut = true; controller.abort(); stopRequest(new Error('搜索请求超时'));
  }, SEARCH_REQUEST_TIMEOUT_MS);
  const onAbort = () => { controller.abort(); stopRequest(new Error('搜索已取消')); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await Promise.race([(isTauri() ? nativeFetch : globalThis.fetch)(url, {
      ...init, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
      maxRedirections: 0, connectTimeout: 10_000, signal: controller.signal,
    }), stopped]);
    const text = await Promise.race([boundedText(response, controller), stopped]);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      if (response.ok) {
        throw new Error('搜索服务未返回有效 JSON，请检查服务地址');
      }
    }
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    if (signal?.aborted) {
      throw new Error('搜索已取消');
    }
    if (timedOut) {
      throw new Error('搜索请求超时（15 秒），请稍后重试');
    }
    if (error instanceof Error && /^(搜索响应过大|搜索服务未返回)/.test(error.message)) {
      throw error;
    }
    throw new Error('搜索服务连接失败，请检查网络或代理后重试');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
