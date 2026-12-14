import { startModelTrace, type ModelTraceContext } from './modelTrace';
import { observeCachePrefix } from './cachePrefix';

export async function modelTraceFetch(input: string, init: RequestInit, send: () => Promise<Response>, context?: ModelTraceContext): Promise<Response> {
  init.signal?.throwIfAborted();
  await observeCachePrefix(context, input, init.body);
  init.signal?.throwIfAborted();
  const span = await startModelTrace(input, init, context);
  if (!span) { init.signal?.throwIfAborted(); return send(); }
  let response: Response;
  try { init.signal?.throwIfAborted(); response = await send(); await span.headers(response); }
  catch (error) { await span.end(init.signal?.aborted ? 'cancelled' : 'error'); throw error; }
  if (!response.body) { await span.end('completed'); return response; }
  const reader = response.body.getReader();
  let ended = false;
  let bytes = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (ended) return;
      try {
        const chunk = await reader.read();
        if (ended) return;
        if (chunk.done) { ended = true; reader.releaseLock(); await span.end('completed', bytes); controller.close(); }
        else { bytes += chunk.value.byteLength; controller.enqueue(chunk.value); }
      } catch (error) {
        if (ended) return;
        ended = true; reader.releaseLock();
        await span.end(init.signal?.aborted ? 'cancelled' : 'error', bytes); controller.error(error);
      }
    },
    async cancel(reason) {
      if (ended) return; ended = true;
      try { await reader.cancel(reason); } finally { reader.releaseLock(); await span.end('cancelled', bytes); }
    },
  }, { highWaterMark: 0 });
  const traced = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  for (const key of ['url', 'redirected', 'type'] as const) Object.defineProperty(traced, key, { value: response[key] });
  return traced;
}
