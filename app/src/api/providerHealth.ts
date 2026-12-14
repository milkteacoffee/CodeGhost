import { persistentStorage, updatePersistentItem } from './persistentKv';
import { failoverTuning, type FailoverTuning } from './failoverTuning';
export { probeOnce } from './providerProbe';

export type BreakerState = 'closed' | 'open' | 'half-open';
export type FailureKind = 'network' | 'rate-limit' | 'credentials' | 'quota' | 'request' | 'stream' | 'model-missing';
export interface ProviderFailure { kind: FailureKind; code: number; retryAfter?: number }
export interface EndpointHealth {
  rev: number;
  status: BreakerState;
  consecutiveFailures: number;
  openUntil?: number;
  cooldownMs: number;
  latencyP50: number;
  samples: number[];
  lastError?: ProviderFailure;
}
const KEY = 'codeghost.endpoint-health.v1';
export const INITIAL_COOLDOWN_MS = 30_000;
export const MAX_COOLDOWN_MS = 15 * 60_000;

/**
 * 健康状态分两级，键的构造必须唯一：
 * - 供应商级用供应商 id（凭据、额度、网关这类影响该站全部模型的故障）。
 * - 模型级用「供应商::模型」（限流、流中断这类常常只针对单个模型的故障）。
 *
 * 两级分开是为了让「换个模型重试」成为可能：旧实现只有供应商级，
 * 一个模型被限流就会把整个供应商打进冷却，其它可用模型一起被跳过。
 */
export function endpointKey(providerId: string, model: string): string {
  return `${providerId}::${model.trim()}`;
}

export function freshHealth(): EndpointHealth {
  return { rev: 0, status: 'closed', consecutiveFailures: 0, cooldownMs: failoverTuning().initialCooldownMs, latencyP50: 0, samples: [] };
}
function readAll(raw = persistentStorage.getItem(KEY)): Record<string, EndpointHealth> {
  try { const value = JSON.parse(raw || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
export function getEndpointHealth(id: string, now = Date.now()): EndpointHealth {
  return normalizeHealth(readAll()[id], now);
}
function normalizeHealth(value: EndpointHealth | undefined, now: number): EndpointHealth {
  if (!value || !['closed', 'open', 'half-open'].includes(value.status)) return freshHealth();
  const health = { ...freshHealth(), ...value, samples: (Array.isArray(value.samples) ? value.samples : []).filter(Number.isFinite).slice(-20) };
  const tuning = failoverTuning();
  health.rev = Number.isSafeInteger(health.rev) && health.rev >= 0 ? health.rev : 0;
  health.consecutiveFailures = Number.isSafeInteger(health.consecutiveFailures) && health.consecutiveFailures >= 0 ? health.consecutiveFailures : 0;
  health.cooldownMs = health.status === 'closed' ? tuning.initialCooldownMs
    : Math.min(tuning.maxCooldownMs, Math.max(tuning.initialCooldownMs, health.cooldownMs || 0));
  if (health.status === 'open' && (!Number.isFinite(health.openUntil) || health.openUntil! <= now)) health.status = 'half-open';
  return health;
}
function updateAll(mutate: (all: Record<string, EndpointHealth>) => Record<string, EndpointHealth>): Record<string, EndpointHealth> {
  const result = updatePersistentItem(KEY, current => JSON.stringify(mutate(readAll(current))));
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent?.(new CustomEvent('codeghost:provider-health'));
  return readAll(result);
}
function saveWithCas(id: string, mutate: (current: EndpointHealth) => EndpointHealth, now = Date.now()): EndpointHealth {
  return updateAll(all => {
    const current = normalizeHealth(all[id], now);
    return { ...all, [id]: { ...mutate(current), rev: current.rev + 1 } };
  })[id];
}
export function initializeEndpointHealth(id: string, failures: number, exhausted: boolean): EndpointHealth {
  if (!readAll()[id] && (failures > 0 || exhausted)) {
    const now = Date.now();
    updateAll(all => all[id] ? all : { ...all, [id]: { ...freshHealth(), rev: 1, status: failures >= 3 || exhausted ? 'open' : 'closed', consecutiveFailures: failures,
      openUntil: now + failoverTuning().initialCooldownMs, lastError: { kind: exhausted ? 'quota' : 'network', code: exhausted ? 402 : 503 } } });
  }
  return getEndpointHealth(id);
}
export function failEndpoint(id: string, failure: ProviderFailure, resetAt?: number, now = Date.now()): EndpointHealth {
  return saveWithCas(id, health => {
    health.lastError = failure;
    health.consecutiveFailures += 1;
    if (health.status !== 'closed' || health.consecutiveFailures >= 3 || ['rate-limit', 'credentials', 'quota'].includes(failure.kind)) {
      const { maxCooldownMs } = failoverTuning();
      if (health.status === 'half-open') health.cooldownMs = Math.min(maxCooldownMs, health.cooldownMs * 2);
      health.status = 'open';
      health.openUntil = failure.kind === 'quota' && resetAt && resetAt > now ? resetAt
        : now + Math.max(health.cooldownMs, Math.min(maxCooldownMs, (failure.retryAfter || 0) * 1000));
    }
    return health;
  }, now);
}
export function succeedEndpoint(id: string, durationMs?: number): EndpointHealth {
  return saveWithCas(id, previous => {
    const samples = [...previous.samples, ...(Number.isFinite(durationMs) ? [Math.max(0, durationMs!)] : [])].slice(-20);
    const sorted = [...samples].sort((left, right) => left - right);
    return { ...freshHealth(), samples, latencyP50: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0 };
  });
}

/** 清掉某个供应商及其全部模型的健康记录，用于「重置」与诊断。 */
export function clearEndpointHealth(providerId: string): void {
  updateAll(all => {
    const prefix = `${providerId}::`;
    for (const key of Object.keys(all)) {
      if (key !== providerId && !key.startsWith(prefix)) continue;
      all[key] = { ...freshHealth(), rev: normalizeHealth(all[key], Date.now()).rev + 1 };
    }
    return all;
  });
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}
export function nextDelay(attempt: number, retryAfter?: number, random = Math.random): number {
  if (retryAfter !== undefined && Number.isFinite(retryAfter)) return Math.min(60_000, Math.max(0, retryAfter * 1000));
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt) * (0.5 + random()));
}
export function classifyProviderFailure(error: unknown, emitted = false): ProviderFailure {
  const message = error instanceof Error ? error.message : String(error);
  const code = Number(message.match(/^API_(\d+)/)?.[1] || 0);
  const retryAfter = (error as { retryAfter?: number })?.retryAfter;
  if ((error as { errorResponseIncomplete?: boolean })?.errorResponseIncomplete === true) {
    return { kind: 'request', code }; // Incomplete error body cannot authorize retries or model/account inference.
  }
  const kind: FailureKind = emitted || message.startsWith('STREAM_') ? 'stream'
    : code === 402 || ([400, 403, 429].includes(code) && /insufficient|balance|credit|quota.*(?:exhaust|exceed|limit)|余额|额度不足|欠费/i.test(message)) ? 'quota'
    : (code === 400 || code === 404) && MODEL_MISSING.test(message) ? 'model-missing'
    : code === 401 || code === 403 ? 'credentials'
    : code === 429 ? 'rate-limit'
    : code === 408 || code === 409 || code >= 500 || (!code && !['NO_KEY', 'ENDPOINT_NOT_FOUND', 'BAILIAN_WORKSPACE_ENDPOINT_REQUIRED'].includes(message)) ? 'network' : 'request';
  return { kind, code, retryAfter };
}
const MODEL_MISSING = new RegExp([
  String.raw`model[_\s-]?(?:not[_\s-]?found|does\s+not\s+exist|is\s+invalid|unavailable)`,
  String.raw`invalid[_\s-]?model|unknown[_\s-]?model|no\s+such\s+model`,
  String.raw`\bmodel\b[^\r\n]{0,120}?\b(?:does\s+not\s+exist|not\s+found|is\s+invalid|is\s+unavailable)\b`,
  '模型(?:不存在|无效|不可用|未找到)',
].join('|'), 'i');

export function recoveryDecision(failure: ProviderFailure, attempt: number,
  tuning: Pick<FailoverTuning, 'attemptsPerProvider' | 'accountThrottleSeconds'> = failoverTuning(),
): 'retry' | 'failover' | 'model-failover' | 'throw' {
  if (failure.kind === 'request' || failure.kind === 'stream') return 'throw';
  if (failure.kind === 'model-missing') return 'model-failover';
  if (failure.kind === 'credentials' || failure.kind === 'quota') return 'failover';
  if ((failure.code ?? 0) >= 500 && (failure.retryAfter ?? 0) > 0) return 'failover';
  if (failure.kind === 'rate-limit' && (failure.retryAfter || 0) > tuning.accountThrottleSeconds) return 'failover';
  return attempt + 1 < tuning.attemptsPerProvider ? 'retry' : 'failover';
}
export function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason || new DOMException('Stopped', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
