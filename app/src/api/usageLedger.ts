import type { RequestObservation } from './requestObservation';
import { appendRecentRequestAudit } from './recentRequestAudits';
import { auditForObservation } from './requestAudit';
import { endpointStatsDay } from './providerStats';
import { persistentStorage, updatePersistentItem } from './persistentKv';
import { priceTokenUsage, type TokenPricing } from './modelPricing';
import { isModelOutputType } from './modelOutputTypes';
import { carryOmittedUsage, parseUsageBudgetCarry, type UsageBudgetCarry } from './usageBudgetCarry';
import { MAX_BUDGET_RECEIPTS, parseBudgetReceipts, validBudgetDay, validBudgetIdentity, type UsageBudgetReceipt } from './usageBudgetReceipt';
import { addAnnualCoding, parseAnnualCoding, seedAnnualCoding } from './annualCoding';

export const USAGE_PURPOSES = ['development', 'planning', 'compaction', 'memory', 'subagent', 'review', 'generation', 'cache', 'probe', 'chat', 'enhancement', 'companion'] as const;
export type UsagePurpose = typeof USAGE_PURPOSES[number];
export const USAGE_RETENTION_DAYS = 60;
export const MAX_USAGE_BUCKETS = 4096;
export const USAGE_LEDGER_KEY = 'codeghost.usage-ledger.v1';

export interface UsageEntry {
  day: string;
  purpose: UsagePurpose;
  providerId: string;
  model: string;
  modelType?: RequestObservation['modelType'];
  requests: number;
  failures: number;
  cancelledRequests: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  failureRetryCost?: number;
  failureRetryUnknownRequests?: number;
  retryRequests?: number;
  usdCost?: number;
  unpricedRequests: number;
  estimatedRequests: number;
  /** 内部桶至多关联一个会话，避免将整桶成本重复分给多个会话。 */
  sessionIds: string[];
}

export interface UsageLedger {
  entries: UsageEntry[];
  expiredRequests: number;
  omittedRequests: number;
  /** 辅助概要按原值保留，读取/更新时独立校验，不能阻断核心费用预算。 */
  annualCoding?: unknown;
  annualCodingPaused?: boolean;
  budgetCarry?: UsageBudgetCarry;
  budgetReceipts?: UsageBudgetReceipt[];
  /** 独立有界的请求观察详情；损坏时保留原值，不清空财务账本。 */
  requestAuditHistory?: unknown;
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86400000;
const validCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const COUNTERS = ['requests', 'failures', 'cancelledRequests', 'inputTokens', 'outputTokens', 'unpricedRequests', 'estimatedRequests'] as const;
const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;

/** 核心费用损坏时拒绝；辅助年度字段原样保留并独立校验，不将失败当作零费用。 */
export function parseUsageLedger(raw: string | null): UsageLedger {
  if (raw === null) return { entries: [], expiredRequests: 0, omittedRequests: 0 };
  if (raw.length > 8 * 1024 * 1024) throw new Error('用量台账超过读取上限');
  const value = JSON.parse(raw) as UsageLedger;
  if (!value || !Array.isArray(value.entries) || value.entries.length > MAX_USAGE_BUCKETS
    || !validCount(value.expiredRequests) || !validCount(value.omittedRequests)) throw new Error('用量台账结构损坏');
  const keys = new Set<string>();
  const entries = value.entries.map(row => {
    if (!row || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)
      || !Number.isFinite(dayNumber(row.day)) || new Date(dayNumber(row.day) * 86400000).toISOString().slice(0, 10) !== row.day
      || !USAGE_PURPOSES.includes(row.purpose) || !identity(row.providerId) || !identity(row.model)
      || row.modelType !== undefined && row.modelType !== 'audio-transcription' && !isModelOutputType(row.modelType)
      || !COUNTERS.every(key => validCount(row[key])) || !Number.isFinite(row.cost) || row.cost < 0
      || (row.usdCost !== undefined && (!Number.isFinite(row.usdCost) || row.usdCost < 0))
      || row.failures + row.cancelledRequests > row.requests
      || row.unpricedRequests > row.requests || row.estimatedRequests > row.requests
      || (row.failureRetryCost !== undefined && (!Number.isFinite(row.failureRetryCost) || row.failureRetryCost < 0 || row.failureRetryCost > row.cost + 1e-10 * Math.max(1, row.cost)))
      || (row.failureRetryUnknownRequests !== undefined && (!validCount(row.failureRetryUnknownRequests) || row.failureRetryUnknownRequests > row.requests))
      || (row.retryRequests !== undefined && (!validCount(row.retryRequests) || row.retryRequests > row.requests))
      || !Array.isArray(row.sessionIds) || row.sessionIds.length > 1 || !row.sessionIds.every(identity)) {
      throw new Error('用量台账记录损坏');
    }
    const key = JSON.stringify([row.day, row.purpose, row.providerId, row.model, row.sessionIds, row.modelType]);
    if (keys.has(key)) throw new Error('用量台账包含重复桶');
    keys.add(key);
    return { day: row.day, purpose: row.purpose, providerId: row.providerId, model: row.model,
      ...(row.modelType ? { modelType: row.modelType } : {}),
      requests: row.requests, failures: row.failures, cancelledRequests: row.cancelledRequests,
      inputTokens: row.inputTokens, outputTokens: row.outputTokens, cost: row.cost,
      ...(row.failureRetryCost !== undefined ? { failureRetryCost: row.failureRetryCost } : {}),
      ...(row.failureRetryUnknownRequests !== undefined ? { failureRetryUnknownRequests: row.failureRetryUnknownRequests } : {}),
      ...(row.retryRequests !== undefined ? { retryRequests: row.retryRequests } : {}),
      ...(row.usdCost !== undefined ? { usdCost: row.usdCost } : {}),
      unpricedRequests: row.unpricedRequests, estimatedRequests: row.estimatedRequests, sessionIds: [...row.sessionIds] };
  });
  const budgetCarry = parseUsageBudgetCarry(value.budgetCarry, value.omittedRequests);
  return { entries, expiredRequests: value.expiredRequests, omittedRequests: value.omittedRequests,
    ...(value.requestAuditHistory !== undefined ? { requestAuditHistory: value.requestAuditHistory } : {}),
    ...(value.annualCoding !== undefined ? { annualCoding: value.annualCoding } : {}),
    ...(value.annualCodingPaused ? { annualCodingPaused: true } : {}),
    ...(value.budgetReceipts !== undefined ? { budgetReceipts: parseBudgetReceipts(value.budgetReceipts) } : {}),
    ...(budgetCarry ? { budgetCarry } : {}) };
}

export function readUsageLedger(): UsageLedger {
  return parseUsageLedger(persistentStorage.getItem(USAGE_LEDGER_KEY));
}

export function recordUsage(event: RequestObservation, purpose: UsagePurpose, sessionId?: string,
  pricing?: TokenPricing | null, now = Date.now()): void {
  // CAS 重放必须使用冻结输入，不读变化中的调用方对象。
  const snapshot = { ...event, audit: event.audit ? structuredClone(event.audit) : undefined, usage: event.usage ? { ...event.usage } : undefined,
    mediaCost: event.mediaCost ? { ...event.mediaCost } : undefined };
  const prices = pricing ? { ...pricing } : pricing;
  updatePersistentItem(USAGE_LEDGER_KEY, raw => JSON.stringify(appendUsage(parseUsageLedger(raw), snapshot, purpose, sessionId, prices, now)));
}

/** 纯归集函数，不扣余额；存储层必须先验证旧数据再传入。 */
export function appendUsage(ledger: UsageLedger, event: RequestObservation, purpose: UsagePurpose,
  sessionId?: string, pricing?: TokenPricing | null,
  now = Date.now()): UsageLedger {
  if (event.requestId !== undefined) {
    if (!validBudgetIdentity(event.requestId) || !validBudgetDay(event.requestDay)) throw new Error('请求回执标识无效');
    if (ledger.budgetReceipts?.some(receipt => receipt.requestId === event.requestId)) return ledger;
    if ((ledger.budgetReceipts?.length ?? 0) >= MAX_BUDGET_RECEIPTS) throw new Error('预算回执已满，请保留原账本并处理存储容量');
  }
  if (!USAGE_PURPOSES.includes(purpose) || !event.providerId || event.providerId.length > 256
    || !event.model || event.model.length > 256 || (sessionId !== undefined && (!sessionId || sessionId.length > 256))) {
    throw new Error('用量记录标识无效');
  }
  if (!['success', 'failure', 'cancelled'].includes(event.outcome)) throw new Error('用量结果无效');
  if (event.modelType !== undefined && event.modelType !== 'audio-transcription' && !isModelOutputType(event.modelType)) throw new Error('模型类型无效');
  if (event.mediaCost && (!['generation','cache'].includes(purpose) || event.probe || !Number.isFinite(event.mediaCost.amount)
    || event.mediaCost.amount < 0 || !['CNY', 'USD'].includes(event.mediaCost.currency))) throw new Error('媒体费用记录无效');
  const input = event.usage?.inputTokens ?? 0;
  if (event.retryAttempt !== undefined && (!validCount(event.retryAttempt) || event.retryAttempt > 10000)) throw new Error('重试次数无效');
  const output = event.usage?.outputTokens ?? 0;
  if (!validCount(input) || !validCount(output)) throw new Error('用量 token 数无效');
  const day = event.requestDay ?? endpointStatsDay(now);
  const today = dayNumber(endpointStatsDay(now));
  if (event.requestId && (today - dayNumber(day) >= USAGE_RETENTION_DAYS || dayNumber(day) > today)) throw new Error('迟到回执超出保留期，需人工核对，不能作为新请求记账');
  if (!Number.isFinite(today)) throw new Error('用量日期无效');
  const expired = ledger.entries.filter(row => today - dayNumber(row.day) >= USAGE_RETENTION_DAYS);
  const entries = ledger.entries.filter(row => today - dayNumber(row.day) < USAGE_RETENTION_DAYS)
    .map(row => ({ ...row, sessionIds: [...row.sessionIds] }));
  const actualPurpose = event.probe ? 'probe' : purpose;
  const index = entries.findIndex(row => row.day === day && row.purpose === actualPurpose
    && row.providerId === event.providerId && row.model === event.model && row.sessionIds[0] === sessionId && row.modelType === event.modelType);
  const row: UsageEntry = index < 0 ? { day, purpose: actualPurpose, providerId: event.providerId, model: event.model,
    ...(event.modelType ? { modelType: event.modelType } : {}),
    requests: 0, failures: 0, cancelledRequests: 0, inputTokens: 0, outputTokens: 0, cost: 0,
    unpricedRequests: 0, estimatedRequests: 0, sessionIds: sessionId ? [sessionId] : [] } : entries.splice(index, 1)[0];
  const previousRow = { ...row };
  const isFailureRetry = event.outcome !== 'success' || (event.retryAttempt ?? 0) > 0;
  const legacyUnknown = row.failureRetryUnknownRequests ?? row.failures + row.cancelledRequests;
  row.requests++;
  const previousCost = row.cost;
  const previousUncertainty = row.failures + row.cancelledRequests + row.unpricedRequests + row.estimatedRequests;
  if (event.outcome === 'failure') row.failures++;
  else if (event.outcome === 'cancelled') row.cancelledRequests++;
  {
    row.inputTokens += input;
    row.outputTokens += output;
    if (actualPurpose === 'generation' || actualPurpose === 'cache') {
      if (event.outcome !== 'success') row.unpricedRequests++;
      else if (event.mediaCost?.currency === 'CNY') row.cost += event.mediaCost.amount;
      else {
        if (event.mediaCost?.currency === 'USD') row.usdCost = (row.usdCost ?? 0) + event.mediaCost.amount;
        row.unpricedRequests++;
      }
      row.estimatedRequests++;
    } else {
      const priced = event.outcome !== 'success' && !event.usage ? { cost: undefined, estimated: true }
        : priceTokenUsage({ ...event.usage, inputTokens: input, outputTokens: output }, pricing);
      if (priced.cost !== undefined) row.cost += priced.cost;
      else row.unpricedRequests++;
      if (!event.usage || priced.estimated) row.estimatedRequests++;
    }
  }
  if (isFailureRetry) {
    row.failureRetryCost = (row.failureRetryCost ?? 0) + row.cost - previousCost;
    row.failureRetryUnknownRequests = legacyUnknown + (row.unpricedRequests > previousRow.unpricedRequests || row.estimatedRequests > previousRow.estimatedRequests ? 1 : 0);
    row.retryRequests = (row.retryRequests ?? 0) + ((event.retryAttempt ?? 0) > 0 ? 1 : 0);
  }
  if (![row.requests, row.inputTokens, row.outputTokens].every(validCount) || !Number.isFinite(row.cost) || !Number.isFinite(row.usdCost ?? 0)) {
    throw new Error('用量累计超出安全范围');
  }
  entries.unshift(row);
  const omitted = entries.splice(MAX_USAGE_BUCKETS);
  const expiredRequests = ledger.expiredRequests + expired.reduce((sum, item) => sum + item.requests, 0);
  const omittedRequests = ledger.omittedRequests + omitted.reduce((sum, item) => sum + item.requests, 0);
  if (!validCount(expiredRequests) || !validCount(omittedRequests)) throw new Error('用量省略计数超出安全范围');
  const budgetCarry = carryOmittedUsage({ previous: ledger.budgetCarry,
    omittedRequests: ledger.omittedRequests, omitted, today: day });
  const budgetReceipts = event.requestId ? [...(ledger.budgetReceipts ?? []), { requestId: event.requestId, day, cost: row.cost - previousCost,
    uncertaintyUnits: row.failures + row.cancelledRequests + row.unpricedRequests + row.estimatedRequests - previousUncertainty,
    audit: auditForObservation(event, actualPurpose, sessionId) }] : ledger.budgetReceipts;
  // Keep existing financial/deduplication receipts; bounded audit detail is explicitly recent-only.
  if (budgetReceipts) for (let i=0;i<budgetReceipts.length-512;i++) {
    const { audit: _audit, ...receipt } = budgetReceipts[i]; budgetReceipts[i]=receipt;
  }
  const delta = { ...row, requests: row.requests - previousRow.requests,
    failures: row.failures - previousRow.failures, cancelledRequests: row.cancelledRequests - previousRow.cancelledRequests,
    inputTokens: row.inputTokens - previousRow.inputTokens, outputTokens: row.outputTokens - previousRow.outputTokens,
    unpricedRequests: row.unpricedRequests - previousRow.unpricedRequests,
    estimatedRequests: row.estimatedRequests - previousRow.estimatedRequests, cost: row.cost - previousRow.cost };
  let annualCoding = ledger.annualCoding;
  let annualCodingPaused = ledger.annualCodingPaused === true;
  try {
    annualCoding = addAnnualCoding(parseAnnualCoding(annualCoding) ?? seedAnnualCoding(ledger.entries), delta, annualCodingPaused);
  } catch {
    // 年度概要损坏/容量不足只暂停辅助统计，保留原值；核心费用和请求回执继续原子记账。
    annualCodingPaused = true;
  }
  const core: UsageLedger = { entries, expiredRequests, omittedRequests,
    ...(annualCoding !== undefined ? { annualCoding } : {}),
    ...(annualCodingPaused ? { annualCodingPaused: true } : {}),
    ...(budgetCarry ? { budgetCarry } : {}), ...(budgetReceipts ? { budgetReceipts } : {}) };
  const auditCapacity = ledger.requestAuditHistory !== undefined || event.audit
    ? Math.max(128, 8 * 1024 * 1024 - JSON.stringify(core).length - 256) : 128;
  const auditId = event.audit ? event.requestId ?? event.audit.attemptId : undefined;
  const requestAuditHistory = appendRecentRequestAudit(ledger.requestAuditHistory,
    typeof auditId === 'string' && validBudgetIdentity(auditId) ? {
      requestId: auditId, day, cost: row.cost - previousCost,
      uncertaintyUnits: row.failures + row.cancelledRequests + row.unpricedRequests + row.estimatedRequests - previousUncertainty,
      audit: auditForObservation({ ...event, budgetPricing: event.budgetPricing ?? pricing ?? undefined }, actualPurpose, sessionId),
    } : undefined, auditCapacity);
  return { ...core, ...(requestAuditHistory !== undefined ? { requestAuditHistory } : {}) };
}
