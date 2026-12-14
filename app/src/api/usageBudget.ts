import { flushPersistentKv, PersistentKvFlushError, persistentStorage, readPersistentItem, updatePersistentItem } from './persistentKv';
import { parseUsageLedger, readUsageLedger, USAGE_LEDGER_KEY, type UsageLedger } from './usageLedger';
import { endpointStatsDay } from './providerStats';
import { abortable } from './requestDeadline';
import { confirmedRefund, parseUsageReservations, USAGE_RESERVATIONS_KEY, type UsageReservations } from './usageReservationState';

export const USAGE_BUDGET_KEY = 'codeghost.usage-budget.v1';
export const USAGE_BUDGET_STORAGE_KEYS = [USAGE_BUDGET_KEY, USAGE_LEDGER_KEY, USAGE_RESERVATIONS_KEY, 'codeghost.provider-config.v1'] as const;
export interface UsageBudget { daily?: number; monthly?: number; task?: number }
/** 兼容旧调用只改日/月；传入 task 时一并保存，CAS 重放保留未指定字段。 */
export async function saveGlobalUsageBudget(daily: string, monthly: string, task?: string): Promise<void> {
  const amount = (text: string) => {
    const value = text.trim();
    if (!value) return undefined;
    if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('金额格式无效');
    return Number(value);
  };
  const limits = parseUsageBudget(JSON.stringify({ daily: amount(daily), monthly: amount(monthly), ...(task !== undefined ? { task: amount(task) } : {}) }));
  updatePersistentItem(USAGE_BUDGET_KEY, raw => JSON.stringify({ ...parseUsageBudget(raw), daily: limits.daily, monthly: limits.monthly, ...(task !== undefined ? { task: limits.task } : {}) }));
  await flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS);
}
export class UsageBudgetExceeded extends Error {
  readonly scope: 'daily' | 'monthly';
  readonly spent: number;
  readonly limit: number;
  constructor(scope: 'daily' | 'monthly', spent: number, limit: number, basis = '已计价') {
    super(`${scope === 'daily' ? '日' : '月'}预算已达上限（${basis} ¥${spent.toFixed(4)} / ¥${limit.toFixed(4)}），已阻断新请求。请在用量设置调整预算。`);
    this.name = 'UsageBudgetExceeded';
    this.scope = scope;
    this.spent = spent;
    this.limit = limit;
  }
}

/** 缺省字段表示不限额；零表示不允许新增付费请求，不能用 falsy 判定关闭。 */
export function parseUsageBudget(raw: string | null): UsageBudget {
  if (raw === null) return {};
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['daily', 'monthly', 'task'].includes(key))) throw new Error('用量预算配置损坏');
  const result: UsageBudget = {};
  for (const key of ['daily', 'monthly', 'task'] as const) {
    const amount = (value as UsageBudget)[key];
    if (amount === undefined) continue;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER) throw new Error('预算必须为非负有限金额');
    result[key] = amount;
  }
  return result;
}

/** 按本地自然日/月汇总，不使用滚动 30 天代替自然月；未知单价明确保留。 */
export function evaluateUsageBudget(budget: UsageBudget, ledger: UsageLedger, now = Date.now(), reservations?: UsageReservations) {
  const checked = parseUsageBudget(JSON.stringify(budget));
  const data = parseUsageLedger(JSON.stringify(ledger));
  const today = endpointStatsDay(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('预算日期无效');
  const totals = { daily: { cost: 0, unpriced: 0 }, monthly: { cost: 0, unpriced: 0 } };
  for (const row of [...data.entries, ...(data.budgetCarry?.days ?? [])]) {
    if (row.day > today) continue;
    for (const scope of ['daily', 'monthly'] as const) {
      if (scope === 'daily' ? row.day !== today : row.day.slice(0, 7) !== today.slice(0, 7)) continue;
      totals[scope].cost += row.cost;
      totals[scope].unpriced += row.unpricedRequests;
      if (!Number.isFinite(totals[scope].cost) || !Number.isSafeInteger(totals[scope].unpriced)) throw new Error('预算汇总超出安全范围');
    }
  }
  if (reservations) {
    const receipts = new Map(data.budgetReceipts?.map(item => [item.requestId, item]));
    for (const row of reservations.requests) {
      const credit = confirmedRefund(row, receipts.get(row.id));
      if (!credit || row.day > today || row.day.slice(0, 7) !== today.slice(0, 7)) continue;
      totals.monthly.cost -= credit;
      if (row.day === today) totals.daily.cost -= credit;
    }
    for (const total of Object.values(totals)) {
      if (total.cost < -1e-8) throw new Error('退款金额与台账不符');
      total.cost = Math.max(0, total.cost);
    }
  }
  const incomplete = (data.budgetCarry?.unknownRequests ?? data.omittedRequests) > 0;
  return (['daily', 'monthly'] as const).map(scope => {
    const limit = checked[scope];
    const spent = totals[scope].cost;
    const unavailable = limit !== undefined && incomplete;
    return { scope, limit, spent, unpriced: totals[scope].unpriced, incomplete, unavailable,
      blocked: limit !== undefined && spent >= limit,
      near: !unavailable && limit !== undefined && limit > 0 && spent >= limit * 0.8 && spent < limit };
  });
}

/** 必须在实际发请求前调用；配置/账本异常不能降级成“无限预算”。 */
export function assertGlobalUsageBudget(): void {
  const budget = parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY));
  if (budget.daily === undefined && budget.monthly === undefined) return;
  assertEvaluatedUsageBudget(evaluateUsageBudget(budget, readUsageLedger(), Date.now(),
    parseUsageReservations(persistentStorage.getItem(USAGE_RESERVATIONS_KEY))));
}

export class UsageBudgetUnavailable extends Error {
  constructor(reason: 'storage' | 'history' = 'storage', detail?: string) {
    super(detail ? `USAGE_BUDGET_UNAVAILABLE: ${detail}` : reason === 'history'
      ? 'USAGE_BUDGET_UNAVAILABLE: 历史用量明细已淘汰且金额汇总缺失，无法核对花费上限，已阻断新请求；请恢复完整记录，或在用量设置明确取消日/月上限。缺失费用不会当作零，已执行的操作不会回滚。'
      : 'USAGE_BUDGET_UNAVAILABLE: 无法核对最新预算或用量，已阻断新请求；请检查用量设置和本地存储后重试。已执行的操作不会回滚。');
    this.name = 'UsageBudgetUnavailable';
  }
}

function assertEvaluatedUsageBudget(rows: ReturnType<typeof evaluateUsageBudget>): void {
  const blocked = rows.find(row => row.blocked);
  if (blocked) { throw new UsageBudgetExceeded(blocked.scope, blocked.spent, blocked.limit!); }
  if (rows.some(row => row.unavailable)) { throw new UsageBudgetUnavailable('history'); }
}

export async function assertFreshGlobalUsageBudget(signal?: AbortSignal, now?: number): Promise<void> {
  signal?.throwIfAborted();
  try {
    await abortable(flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS), signal);
    const budget = parseUsageBudget(await abortable(readPersistentItem(USAGE_BUDGET_KEY), signal));
    signal?.throwIfAborted();
    if (budget.daily === undefined && budget.monthly === undefined) return;
    const ledger = parseUsageLedger(await abortable(readPersistentItem(USAGE_LEDGER_KEY), signal));
    signal?.throwIfAborted();
    const reservations = parseUsageReservations(await abortable(readPersistentItem(USAGE_RESERVATIONS_KEY), signal));
    assertEvaluatedUsageBudget(evaluateUsageBudget(budget, ledger, now, reservations));
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof UsageBudgetExceeded || error instanceof UsageBudgetUnavailable) throw error;
    if (error instanceof PersistentKvFlushError) {
      const labels: Record<string, string> = { [USAGE_BUDGET_KEY]: '预算设置', [USAGE_LEDGER_KEY]: '用量账本',
        [USAGE_RESERVATIONS_KEY]: '共享预约', 'codeghost.provider-config.v1': '模型定价配置' };
      const unsaved = error.keys.map(key => labels[key] ?? '预算相关数据').join('、');
      throw new UsageBudgetUnavailable('storage', `PERSISTENT_KV_UNSAVED: ${unsaved}尚未保存，已停止新请求；请检查本地存储并重试保存。已执行的操作不会回滚。`);
    }
    throw new UsageBudgetUnavailable();
  }
  signal?.throwIfAborted();
}
