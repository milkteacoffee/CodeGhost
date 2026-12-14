import type { UsageBudgetReceipt } from './usageBudgetReceipt';
import type { RequestAudit } from './requestAudit';
import { verificationDigest } from './verificationIdentity';

const MIN_SAMPLES = 8;
const MAX_SAMPLES = 64;
const BASELINE_LIFETIME_MS = 7 * 86400000;
const ID = /^[a-f0-9]{64}$/;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const rate = (value: unknown): value is number => finite(value) && value <= 1;

export interface CacheRequestPerformance {
  startedAt: number;
  durationMs: number;
  firstOutputMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  responseQuality?: 'progress' | 'repetition' | 'schema' | 'empty' | 'timeout';
}
export interface CacheGuardBaseline {
  revision: 1;
  createdAt: number;
  routeDigest: string;
  recipeDigest: string;
  pricingDigest: string;
  inputBand: number;
  outputBand: number;
  samples: number;
  unitCost?: number;
  firstOutputP95?: number;
  knownShare: number;
  anomalyShare: number;
}
export interface CacheGuardScope { routeDigest: string; recipeDigest: string }
export type CacheGuardDecision = 'collecting' | 'unchanged' | 'baseline-expired' | 'cost' | 'latency' | 'unknown-coverage' | 'response-quality';

/** 仅保留有界的计时和响应结构事实，未知与取消不伪装成零延迟或成功。 */
export function restoreCacheRequestPerformance(raw: unknown): CacheRequestPerformance | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as CacheRequestPerformance;
  if (!Number.isSafeInteger(value.startedAt) || value.startedAt < 0 || !finite(value.durationMs)
    || value.durationMs > 86400000 || value.firstOutputMs !== undefined && (!finite(value.firstOutputMs) || value.firstOutputMs > value.durationMs)
    || [value.inputTokens, value.outputTokens].some(item => item !== undefined && (!Number.isSafeInteger(item) || item < 0))
    || value.responseQuality !== undefined && !['progress', 'repetition', 'schema', 'empty', 'timeout'].includes(value.responseQuality)) return;
  return { startedAt: value.startedAt, durationMs: value.durationMs,
    ...(value.firstOutputMs !== undefined ? { firstOutputMs: value.firstOutputMs } : {}),
    ...(value.inputTokens !== undefined ? { inputTokens: value.inputTokens } : {}),
    ...(value.outputTokens !== undefined ? { outputTokens: value.outputTokens } : {}),
    ...(value.responseQuality ? { responseQuality: value.responseQuality } : {}) };
}

/** 基线不含请求正文或费用授权，只能暂停附加缓存控制。 */
export function restoreCacheGuardBaseline(raw: unknown): CacheGuardBaseline | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as CacheGuardBaseline;
  if (value.revision !== 1 || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0
    || ![value.routeDigest, value.recipeDigest, value.pricingDigest].every(item => typeof item === 'string' && ID.test(item))
    || ![value.inputBand, value.outputBand].every(item => Number.isSafeInteger(item) && item >= 0 && item <= 53)
    || !Number.isSafeInteger(value.samples) || value.samples < MIN_SAMPLES || value.samples > MAX_SAMPLES
    || !rate(value.knownShare) || !rate(value.anomalyShare)
    || value.unitCost !== undefined && !finite(value.unitCost) || value.firstOutputP95 !== undefined && !finite(value.firstOutputP95)) return;
  return { revision: 1, createdAt: value.createdAt, routeDigest: value.routeDigest, recipeDigest: value.recipeDigest,
    pricingDigest: value.pricingDigest, inputBand: value.inputBand, outputBand: value.outputBand, samples: value.samples,
    knownShare: value.knownShare, anomalyShare: value.anomalyShare,
    ...(value.unitCost !== undefined ? { unitCost: value.unitCost } : {}),
    ...(value.firstOutputP95 !== undefined ? { firstOutputP95: value.firstOutputP95 } : {}) };
}
const band = (tokens: number) => Math.floor(Math.log2(Math.max(1, tokens)));
const pricingDigest = (audit: RequestAudit) => verificationDigest(JSON.stringify([
  audit.pricing?.inputPerMillion ?? null, audit.pricing?.outputPerMillion ?? null,
  audit.pricing?.cacheReadPerMillion ?? null, audit.pricing?.cacheWritePerMillion ?? null,
  audit.pricing?.multiplier ?? 1, audit.pricing?.billingMode ?? 'tokens',
  audit.pricing?.requestPrice ?? null, audit.pricing?.currency ?? null,
]));
export function restoreCacheGuardScope(raw: unknown): CacheGuardScope | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as CacheGuardScope;
  return [value.routeDigest, value.recipeDigest].every(item => typeof item === 'string' && ID.test(item))
    ? { routeDigest: value.routeDigest, recipeDigest: value.recipeDigest } : undefined;
}

/** 注入附加缓存字段之前冻结模板身份，避免附加字段本身让基线永远失配。 */
export function cachePolicyGuardScope(input: { endpoint: string; protocol: string; providerId: string; model?:string;sessionId?: string; request: Record<string, unknown> }): CacheGuardScope | undefined {
  if (!input.sessionId) return;
  try {
    const endpoint = new URL(input.endpoint);
    const systemMessages = Array.isArray(input.request.messages) ? input.request.messages.filter(message => message
      && typeof message === 'object' && (message as Record<string, unknown>).role === 'system') : [];
    const { messages: _messages, input: _input, contents:_contents,systemInstruction:_systemInstruction,instructions: _instructions, system: _system, tools: _tools,
      stream: _stream, stream_options: _streamOptions, ...options } = input.request;
    const recipe = JSON.stringify([input.request.tools ?? [], input.request.instructions ?? input.request.system ?? input.request.systemInstruction ?? systemMessages, options]);
    if (recipe.length > 2 * 1024 * 1024) return;
    return { routeDigest: verificationDigest(JSON.stringify([input.providerId, input.request.model??input.model, input.protocol,
      endpoint.origin, endpoint.pathname, input.sessionId])), recipeDigest: verificationDigest(recipe) };
  } catch { return; }
}
function eligible(audit: RequestAudit): boolean {
  return !audit.explicitCache && !!audit.cachePolicy?.guardScope && !!audit.performance
    && audit.purpose !== 'probe' && audit.outcome !== 'cancelled';
}
function matching(audit: RequestAudit, baseline: CacheGuardBaseline): boolean {
  const performance = audit.performance!;
  return audit.cachePolicy?.guardScope?.routeDigest === baseline.routeDigest && audit.cachePolicy.guardScope.recipeDigest === baseline.recipeDigest
    && pricingDigest(audit) === baseline.pricingDigest
    && (performance.inputTokens === undefined || band(performance.inputTokens) === baseline.inputBand)
    && (performance.outputTokens === undefined || band(performance.outputTokens) === baseline.outputBand);
}
function summarize(rows: readonly UsageBudgetReceipt[]) {
  let known = 0, anomalies = 0, cost = 0, tokens = 0;
  const latencies: number[] = [];
  for (const row of rows) {
    const audit = row.audit!, performance = audit.performance!;
    if (audit.cache?.inputTelemetry === 'reported' && audit.cache.cacheTelemetry === 'reported') known++;
    if (performance.responseQuality && performance.responseQuality !== 'progress') anomalies++;
    if (!row.uncertaintyUnits && finite(row.cost) && performance.inputTokens !== undefined && performance.outputTokens !== undefined
      && performance.inputTokens + performance.outputTokens > 0) {
      cost += row.cost; tokens += performance.inputTokens + performance.outputTokens;
    }
    if (performance.firstOutputMs !== undefined) latencies.push(performance.firstOutputMs);
  }
  latencies.sort((left, right) => left - right);
  return { knownShare: known / rows.length, anomalyShare: anomalies / rows.length,
    ...(tokens > 0 && rows.every(row => !row.uncertaintyUnits && finite(row.cost) && row.audit!.performance!.inputTokens !== undefined
      && row.audit!.performance!.outputTokens !== undefined) ? { unitCost: cost / tokens } : {}),
    ...(latencies.length >= MIN_SAMPLES ? { firstOutputP95: latencies[Math.ceil(latencies.length * 0.95) - 1] } : {}) };
}

/** 从已发生的服务默认请求建立同会话、同模板、同费率和输入输出规模的基线，不发送探活。 */
export function captureCacheGuardBaseline(receipts: readonly UsageBudgetReceipt[], target: { providerId: string; model: string }, now = Date.now()): CacheGuardBaseline | undefined {
  if (!Number.isSafeInteger(now) || now < 0) return;
  const seen = new Set<string>();
  const defaults = receipts.filter(row => {
    const audit = row.audit;
    if (seen.has(row.requestId) || !audit || !eligible(audit) || audit.providerId !== target.providerId || audit.model !== target.model
      || audit.cachePolicy?.state === 'applied' || audit.performance!.startedAt > now || now - audit.performance!.startedAt > BASELINE_LIFETIME_MS) return false;
    seen.add(row.requestId); return true;
  });
  const anchor = defaults.find(row => row.audit!.performance!.inputTokens !== undefined && row.audit!.performance!.outputTokens !== undefined)?.audit;
  if (!anchor) return;
  const baseline: CacheGuardBaseline = { revision: 1, createdAt: now,
    routeDigest: anchor.cachePolicy!.guardScope!.routeDigest, recipeDigest: anchor.cachePolicy!.guardScope!.recipeDigest, pricingDigest: pricingDigest(anchor),
    inputBand: band(anchor.performance!.inputTokens!), outputBand: band(anchor.performance!.outputTokens!),
    samples: MIN_SAMPLES, knownShare: 0, anomalyShare: 0 };
  const rows = defaults.filter(row => matching(row.audit!, baseline)).slice(0, MAX_SAMPLES);
  return rows.length >= MIN_SAMPLES ? { ...baseline, samples: rows.length, ...summarize(rows) } : undefined;
}

/** 只做保守停用判断；因果、任务质量和90%命中效果仍需独立真实样本验证。 */
export function evaluateCachePolicyGuard(raw: unknown, receipts: readonly UsageBudgetReceipt[], cycleId: string, now = Date.now()): CacheGuardDecision {
  const baseline = restoreCacheGuardBaseline(raw);
  if (!baseline) return 'collecting';
  if (!Number.isSafeInteger(now) || now < baseline.createdAt || now - baseline.createdAt > BASELINE_LIFETIME_MS) return 'baseline-expired';
  const seen = new Set<string>();
  const rows = receipts.filter(row => {
    const audit = row.audit;
    if (seen.has(row.requestId) || !audit || !eligible(audit) || audit.cachePolicy?.state !== 'applied'
      || audit.cachePolicy.cycleId !== cycleId || audit.performance!.startedAt < baseline.createdAt
      || audit.performance!.startedAt > now || !matching(audit, baseline)) return false;
    seen.add(row.requestId); return true;
  }).slice(0, MAX_SAMPLES);
  if (rows.length < MIN_SAMPLES) return 'collecting';
  const current = summarize(rows);
  if (current.anomalyShare > baseline.anomalyShare + 0.2) return 'response-quality';
  if (current.knownShare < baseline.knownShare - 0.2) return 'unknown-coverage';
  if (current.unitCost !== undefined && baseline.unitCost !== undefined
    && current.unitCost > baseline.unitCost * 1.2 + Number.EPSILON) return 'cost';
  if (current.firstOutputP95 !== undefined && baseline.firstOutputP95 !== undefined
    && current.firstOutputP95 > Math.max(baseline.firstOutputP95 * 1.5, baseline.firstOutputP95 + 500)) return 'latency';
  return 'unchanged';
}
