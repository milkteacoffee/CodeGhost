export interface StreamPatch { streamText?: string; streamThinking?: string }

export function createStreamBatch(emit: (patch: StreamPatch) => void, intervalMs = 50) {
  let pending: StreamPatch | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let snapshot: StreamPatch = {};
  const clearPending = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };
  const flush = () => {
    const patch = pending;
    clearPending();
    if (patch && !closed) emit(patch);
  };
  return {
    push(patch: StreamPatch) {
      if (closed) return;
      snapshot = { ...snapshot, ...patch };
      pending = { ...pending, ...patch };
      if (timer === undefined) timer = setTimeout(flush, intervalMs);
    },
    clear() { clearPending(); snapshot = {}; },
    snapshot() { return { ...snapshot }; },
    flush,
    close() { clearPending(); closed = true; },
  };
}
