import { providerFetch } from '../chat';
import { abortable, createRequestDeadline } from '../requestDeadline';
import type { GenerationEndpointKind } from './types';
import type { ModelTraceContext } from '../modelTrace';

export const IMAGE_GENERATION_TIMEOUT_MS = 600_000;
export const MEDIA_GENERATION_TIMEOUT_MS = 120_000;
export const GENERATION_CONNECT_TIMEOUT_MS = 15_000;

export const generationTimeoutMs = (kind: GenerationEndpointKind): number =>
  kind === 'image' || kind === 'image-edit' ? IMAGE_GENERATION_TIMEOUT_MS : MEDIA_GENERATION_TIMEOUT_MS;

export async function requestGenerationResponse(input: string, init: RequestInit, kind: GenerationEndpointKind, insecureHttpOrigin?: string, trace?: ModelTraceContext): Promise<Response> {
  const timeout = generationTimeoutMs(kind);
  const deadline = createRequestDeadline(timeout, init.signal ?? undefined,
    new Error(`GENERATION_TIMEOUT: 生成响应等待已达${timeout / 60_000}分钟，已停止本地等待；这不代表供应商未收到请求，请先核对供应商任务与账单，不会自动重试。`));
  try {
    deadline.signal.throwIfAborted();
    const pending = providerFetch(input, { ...init, signal: deadline.signal }, {
      replay: false, binary: true, insecureHttpOrigin, timeoutMs: timeout + 1000, connectTimeoutMs: GENERATION_CONNECT_TIMEOUT_MS, trace,
    });
    void pending.then(response => {
      if (deadline.signal.aborted) void response.body?.cancel().catch(() => {});
    }, () => {});
    const response = await abortable(pending, deadline.signal);
    deadline.signal.throwIfAborted();
    if (!response.body) { deadline.dispose(); return response; }
    const reader = response.body.getReader();
    let finished = false;
    let abort: () => void;
    const release = () => { deadline.signal.removeEventListener('abort', abort); deadline.dispose(); };
    const cancel = (reason: unknown) => reader.cancel(reason).catch(() => {}).finally(() => reader.releaseLock());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        abort = () => {
          if (finished) return;
          finished = true; release();
          controller.error(deadline.signal.reason);
          void cancel(deadline.signal.reason);
        };
        deadline.signal.addEventListener('abort', abort, { once: true });
        if (deadline.signal.aborted) abort();
      },
      async pull(controller) {
        if (finished) return;
        try {
          const chunk = await reader.read();
          if (finished) return;
          if (chunk.done) { finished = true; release(); reader.releaseLock(); controller.close(); }
          else controller.enqueue(chunk.value);
        } catch (error) {
          if (finished) return;
          finished = true; release(); controller.error(error); void cancel(error);
        }
      },
      cancel(reason) {
        if (finished) return;
        finished = true; release(); return cancel(reason);
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    deadline.dispose();
    deadline.signal.throwIfAborted();
    throw error;
  }
}
