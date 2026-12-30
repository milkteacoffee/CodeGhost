import { createStreamRate } from './streamRate';

export interface StreamPatch { streamText?: string; streamThinking?: string }

export function createStreamBatch(emit: (patch: StreamPatch) => void, intervalMs = 50) {
  const rate = createStreamRate();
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
    if (patch && !closed) {
      rate.sample(patch);
      emit(patch);
    }
  };
  return {
    rate,
    push(patch: StreamPatch) {
      if (closed) return;
      snapshot = { ...snapshot, ...patch };
      pending = { ...pending, ...patch };
      if (timer === undefined) timer = setTimeout(flush, intervalMs);
    },
    clear() { clearPending(); snapshot = {}; rate.reset(); },
    snapshot() { return { ...snapshot }; },
    flush,
    close() { clearPending(); closed = true; rate.reset(); },
  };
}
