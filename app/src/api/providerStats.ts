import { flushPersistentKv, persistentStorage, updatePersistentItem } from './persistentKv';
import { reportIdentity } from './reportIdentity';

export const ENDPOINT_STATS_KEY = 'codeghost.endpoint-stats.v1';
export const ENDPOINT_STATS_DAYS = 14;
export const MAX_ENDPOINT_BUCKETS = 2048;
export const MAX_DIAGNOSTIC_BUCKETS = 500;
export const STATS_FLUSH_TIMEOUT_MS = 250;
const DAY_MS = 86_400_000;
const COUNTERS = ['requests', 'failures', 'switchedAway', 'switchedTo', 'latencySum', 'latencySamples'] as const;

export interface EndpointDayStats {
  providerId: string;
  model: string;
  day: string;
  requests: number;
  failures: number;
  switchedAway: number;
  switchedTo: number;
  latencySum: number;
  latencySamples: number;
}

export interface EndpointObservation {
  model: string;
  previous?: { providerId: string; model: string };
}

export interface EndpointStatsReport {
  retentionDays: number;
  omittedBuckets: number;
  buckets: Array<Omit<EndpointDayStats, 'providerId' | 'model'> & { provider: number; model: number }>;
}

export function endpointStatsDay(now = Date.now()): string {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dayNumber(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const stamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? stamp / DAY_MS : NaN;
}

function validIdentity(providerId: unknown, model: unknown): boolean {
  return typeof providerId === 'string' && providerId.length > 0 && providerId.length <= 256
    && typeof model === 'string' && model.length <= 256;
}

function validBucket(value: unknown, today: number): value is EndpointDayStats {
  if (!value || typeof value !== 'object') return false;
  const bucket = value as EndpointDayStats;
  const age = today - dayNumber(bucket.day);
  return validIdentity(bucket.providerId, bucket.model) && age >= 0 && age < ENDPOINT_STATS_DAYS
    && COUNTERS.every(field => Number.isFinite(bucket[field]) && bucket[field] >= 0
      && bucket[field] <= Number.MAX_SAFE_INTEGER && (field === 'latencySum' || Number.isInteger(bucket[field])))
    && bucket.failures <= bucket.requests && bucket.latencySamples <= bucket.requests;
}

export function listEndpointStats(providerId?: string, now = Date.now(), raw = persistentStorage.getItem(ENDPOINT_STATS_KEY)): EndpointDayStats[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    const today = dayNumber(endpointStatsDay(now));
    return parsed.filter((bucket): bucket is EndpointDayStats => validBucket(bucket, today))
      .sort((left, right) => right.day.localeCompare(left.day)).slice(0, MAX_ENDPOINT_BUCKETS)
      .filter(bucket => providerId === undefined || bucket.providerId === providerId)
      .map(bucket => ({ providerId: bucket.providerId, model: bucket.model, day: bucket.day,
        requests: bucket.requests, failures: bucket.failures, switchedAway: bucket.switchedAway,
        switchedTo: bucket.switchedTo, latencySum: bucket.latencySum, latencySamples: bucket.latencySamples }));
  } catch { return []; }
}

function bucketFor(rows: EndpointDayStats[], providerId: string, model: string, day: string): EndpointDayStats {
  return rows.find(row => row.providerId === providerId && row.model === model && row.day === day)
    ?? { providerId, model, day, requests: 0, failures: 0, switchedAway: 0, switchedTo: 0, latencySum: 0, latencySamples: 0 };
}

function addCounter(value: number, amount = 1): number {
  return Math.min(Number.MAX_SAFE_INTEGER, value + amount);
}

export function recordEndpointStat(providerId: string, model: string,
  event: { ok: boolean; durationMs?: number; previous?: EndpointObservation['previous'] }, now = Date.now()): void {
  if (!validIdentity(providerId, model)) return;
  try {
    updatePersistentItem(ENDPOINT_STATS_KEY, raw => {
      const rows = listEndpointStats(undefined, now, raw);
      const day = endpointStatsDay(now);
      const current = bucketFor(rows, providerId, model, day);
      current.requests = addCounter(current.requests);
      if (!event.ok) current.failures = addCounter(current.failures);
      if (Number.isFinite(event.durationMs) && event.durationMs! >= 0) {
        current.latencySum = addCounter(current.latencySum, event.durationMs!);
        current.latencySamples = addCounter(current.latencySamples);
      }
      const changed = [current];
      const previous = event.previous;
      if (previous && validIdentity(previous.providerId, previous.model)
        && (previous.providerId !== providerId || previous.model !== model)) {
        const source = bucketFor(rows, previous.providerId, previous.model, day);
        source.switchedAway = addCounter(source.switchedAway);
        current.switchedTo = addCounter(current.switchedTo);
        changed.push(source);
      }
      const next = [...changed, ...rows.filter(row => !changed.includes(row))].slice(0, MAX_ENDPOINT_BUCKETS);
      return JSON.stringify(next);
    });
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent?.(new CustomEvent('codeghost:provider-stats'));
    }
  } catch { console.warn('接入点统计保存失败，不影响模型请求结果'); }
}

export function summarizeEndpointStats(rows: readonly EndpointDayStats[], now = Date.now()) {
  const today = dayNumber(endpointStatsDay(now));
  const recent = rows.filter(row => today - dayNumber(row.day) >= 0 && today - dayNumber(row.day) < 7);
  const total = recent.reduce((sum, row) => ({ requests: sum.requests + row.requests, failures: sum.failures + row.failures,
    switchedAway: sum.switchedAway + row.switchedAway, switchedTo: sum.switchedTo + row.switchedTo,
    latencySum: sum.latencySum + row.latencySum, latencySamples: sum.latencySamples + row.latencySamples }),
  { requests: 0, failures: 0, switchedAway: 0, switchedTo: 0, latencySum: 0, latencySamples: 0 });
  return { ...total, failureRate: total.requests ? total.failures / total.requests : undefined,
    averageLatencyMs: total.latencySamples ? total.latencySum / total.latencySamples : undefined };
}

export function buildEndpointStatsReport(): EndpointStatsReport {
  const rows = listEndpointStats();
  const providers = reportIdentity();
  const models = reportIdentity();
  const buckets = rows.slice(0, MAX_DIAGNOSTIC_BUCKETS).map(({ providerId, model, ...bucket }) => {
    const key = JSON.stringify([providerId, model]);
    return { ...bucket, provider: providers(providerId), model: models(key) };
  });
  return { retentionDays: ENDPOINT_STATS_DAYS, omittedBuckets: rows.length - buckets.length, buckets };
}

export async function flushEndpointStats(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([flushPersistentKv([ENDPOINT_STATS_KEY]), new Promise<void>(resolve => {
      timer = setTimeout(() => { console.warn('接入点记录落盘超时，后台继续保存'); resolve(); }, STATS_FLUSH_TIMEOUT_MS);
    })]);
  } catch { console.warn('接入点记录未完全落盘，保留内存统计与存储告警'); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
