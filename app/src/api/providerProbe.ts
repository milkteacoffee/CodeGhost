import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { abortable } from './requestDeadline';

export const PROBE_LOCK_KEY = 'codeghost.endpoint-probe-lock.v1';
export const PROBE_LOCK_TTL_MS = 15_000;
type ProbeLease = { owner: string; expiresAt: number };
const probes = new Map<string, Promise<unknown>>();

function leasesFrom(value: string | null, now: number): Record<string, ProbeLease> {
  try {
    const parsed = JSON.parse(value || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, ProbeLease] => {
      const lease = entry[1] as ProbeLease;
      return Boolean(lease) && typeof lease.owner === 'string' && Number.isFinite(lease.expiresAt) && lease.expiresAt > now;
    }));
  } catch { return {}; }
}

export async function updateProbeLease(id: string, owner: string, action: 'acquire' | 'renew' | 'release', now?: number): Promise<boolean> {
  let current = await readPersistentItem(PROBE_LOCK_KEY);
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    const leaseNow = now ?? Date.now();
    const leases = leasesFrom(current, leaseNow);
    const lease = Object.hasOwn(leases, id) ? leases[id] : undefined;
    if (action === 'acquire' ? Boolean(lease && lease.owner !== owner) : lease?.owner !== owner) return false;
    if (action === 'release') delete leases[id];
    else Object.defineProperty(leases, id, { value: { owner, expiresAt: leaseNow + PROBE_LOCK_TTL_MS }, enumerable: true, configurable: true });
    const result = await compareExchangePersistentItem(PROBE_LOCK_KEY, current, JSON.stringify(leases));
    if (result.swapped) return true;
    current = result.currentValue;
  }
  return false;
}

export class ProbeBusyError extends Error {
  constructor() { super('PROBE_BUSY: 此供应商正在其他窗口测试连接，请稍后重试'); this.name = 'ProbeBusyError'; }
}

export async function probeOnce<Result>(id: string, probe: (signal: AbortSignal) => Promise<Result>, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  const existing = probes.get(id);
  if (existing) return abortable(existing as Promise<Result>, signal);
  const operation = Promise.resolve().then(async () => {
    const owner = crypto.randomUUID();
    if (!await updateProbeLease(id, owner, 'acquire')) throw new ProbeBusyError();
    const controller = new AbortController();
    const activeSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewal: Promise<void> = Promise.resolve();
    const schedule = () => {
      timer = setTimeout(() => {
        renewal = (async () => {
          try {
            if (!await updateProbeLease(id, owner, 'renew')) throw new Error('探活租约已失效');
            if (!stopped) schedule();
          } catch { controller.abort(new DOMException('探活租约丢失，已停止测试', 'AbortError')); }
        })();
      }, PROBE_LOCK_TTL_MS / 3);
    };
    try {
      activeSignal.throwIfAborted();
      schedule();
      return await abortable(probe(activeSignal), activeSignal);
    } finally {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      await renewal;
      try { await updateProbeLease(id, owner, 'release'); } catch { console.warn('探活租约释放失败，将在到期后恢复'); }
    }
  }).finally(() => probes.delete(id));
  probes.set(id, operation);
  return abortable(operation, signal);
}
