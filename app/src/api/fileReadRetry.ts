export async function retryFileRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  try { return await read(); }
  catch (error) {
    signal?.throwIfAborted();
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const message = error instanceof Error ? error.message : String(error);
    if (!/\b(?:EBUSY|EINTR|ETIMEDOUT|ERROR_SHARING_VIOLATION)\b|正由另一进程使用|being used by another process/i.test(`${code} ${message}`)
      || /EACCES|EPERM|denied|未授权|拒绝|权限|不存在|not found/i.test(message)) throw error;
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 80);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    signal?.throwIfAborted();
    return read();
  }
}
