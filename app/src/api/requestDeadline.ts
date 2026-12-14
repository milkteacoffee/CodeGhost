export function abortable<Result>(operation: Promise<Result>, signal?: AbortSignal): Promise<Result> {
  if (!signal) return operation;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Stopped', 'AbortError'));
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function createRequestDeadline(timeoutMs: number, parent?: AbortSignal, timeoutReason?: Error) {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let expiresAt = Date.now() + timeoutMs;
  let pausedRemaining = timeoutMs;
  let pauses = 0;
  const expire = () => controller.abort(timeoutReason ?? new Error(`FAILOVER_DEADLINE: 本次模型调用已达到整体时限（${Math.round(timeoutMs / 1000)}秒），已停止请求与切换。此前已执行的操作不会回滚，请检查任务记录后继续；可在模型中心高级设置调整单次调用时限。`));
  let timer = setTimeout(expire, timeoutMs);
  let disposed = false;
  const stopTimer = () => clearTimeout(timer);
  signal.addEventListener('abort', stopTimer, { once: true });
  if (signal.aborted) stopTimer();
  const remainingMs = () => Math.max(0, pauses > 0 ? pausedRemaining : expiresAt - Date.now());
  const check = () => { if (remainingMs() === 0) expire(); signal.throwIfAborted(); };
  return {
    signal,
    expired: () => controller.signal.aborted && !parent?.aborted,
    remainingMs,
    check,
    async pauseFor<T>(operation: () => Promise<T>): Promise<T> {
      check();
      if (pauses === 0) { pausedRemaining = remainingMs(); stopTimer(); }
      pauses += 1;
      try { return await abortable(operation(), signal); }
      finally {
        pauses -= 1;
        if (pauses === 0 && !disposed && !signal.aborted) {
          expiresAt = Date.now() + pausedRemaining;
          timer = setTimeout(expire, pausedRemaining);
        }
      }
    },
    dispose: () => { disposed = true; stopTimer(); signal.removeEventListener('abort', stopTimer); },
  };
}
