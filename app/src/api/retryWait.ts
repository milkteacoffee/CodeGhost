import { waitForRetry } from './providerHealth';

export interface RetryWaitEvent {
  id: string;
  phase: 'waiting' | 'finished';
  providerId: string;
  model: string;
  delayMs: number;
  retryAt: number;
  source: 'retry-after' | 'backoff' | 'read-stage-recovery' | 'reconnect' | 'history-replay';
}
let sequence = 0;

/** Observe an already authorized request retry; never schedules another task or changes recovery policy. */
export async function waitForRateLimitRetry(providerId: string, model: string, delayMs: number,
  retryAfter: number | undefined, signal: AbortSignal, observe?: (event: RetryWaitEvent) => void, source?: 'reconnect' | 'history-replay'): Promise<void> {
  signal.throwIfAborted();
  const event: RetryWaitEvent = { id: `retry-wait-${++sequence}`, phase: 'waiting', providerId, model, delayMs,
    retryAt: Date.now() + delayMs, source: source ?? (Number.isFinite(retryAfter) ? 'retry-after' : 'backoff') };
  const notify = (phase: RetryWaitEvent['phase']) => {
    try { observe?.({ ...event, phase }); } catch { /* UI observation cannot change request recovery. */ }
  };
  notify('waiting');
  try { await waitForRetry(delayMs, signal); }
  finally { notify('finished'); }
}

export function retryWaitSeconds(retryAt: number, now = Date.now()): number {
  return Number.isFinite(retryAt) ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;
}

export async function waitForReadStageRecovery(providerId: string, model: string, signal?: AbortSignal,
  observe?: (event: RetryWaitEvent) => void): Promise<void> {
  signal?.throwIfAborted();
  const event: RetryWaitEvent = { id: `read-stage-recovery-${++sequence}`, phase: 'waiting', providerId, model,
    delayMs: 250, retryAt: Date.now() + 250, source: 'read-stage-recovery' };
  const notify = (phase: RetryWaitEvent['phase']) => {
    try { observe?.({ ...event, phase }); } catch {}
  };
  notify('waiting');
  try { await waitForRetry(250, signal); }
  finally { notify('finished'); }
}
