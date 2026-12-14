export const STREAM_IDLE_TIMEOUT_MS = 90_000;

/** 保留整体时限等中止原因，避免全部变成无诊断信息的 AbortError。 */
function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? Object.assign(new Error('Request cancelled'), { name: 'AbortError' });
}

/** A stalled native stream or cancel callback must not hold the agent loop forever. */
export async function readStreamChunk<T>(reader: ReadableStreamDefaultReader<T>, signal?: AbortSignal, timeoutMs = STREAM_IDLE_TIMEOUT_MS): Promise<ReadableStreamReadResult<T>> {
  if (signal?.aborted) throw abortReason(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const interruption = new Promise<never>((_resolve, reject) => {
    abort = () => reject(abortReason(signal));
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(new Error('STREAM_IDLE_TIMEOUT: 模型连接连续 90 秒没有返回数据，请重试或检查供应商连接。')), timeoutMs);
  });
  try { return await Promise.race([reader.read(), interruption]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
