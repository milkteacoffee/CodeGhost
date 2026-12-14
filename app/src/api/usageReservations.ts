import { abortable } from './requestDeadline';
import { compareExchangePersistentSnapshot, flushPersistentKv, readPersistentItem, reportPersistenceIssue, persistentStorage } from './persistentKv';
import { USAGE_BUDGET_KEY, USAGE_BUDGET_STORAGE_KEYS, parseUsageBudget, UsageBudgetExceeded, UsageBudgetUnavailable } from './usageBudget';
import { USAGE_LEDGER_KEY, parseUsageLedger } from './usageLedger';
import { endpointStatsDay } from './providerStats';
import { getPricing } from './providerConfig';
import { priceTokenUsage } from './modelPricing';
import { evaluateSharedUsageBudget, sharedTaskOccupied, usageUncertainty } from './usageReservationBalance';
import { parseUsageReservations, reservationCharge, settleReservation, USAGE_RESERVATIONS_KEY, type UsageReservation, type UsageReservations } from './usageReservationState';
import { MAX_BUDGET_RECEIPTS, validBudgetAmount, validBudgetIdentity } from './usageBudgetReceipt';
import { estimateUsageReservation } from './usageReservationPolicy';
import type { ChatMessage } from './chat';
import type { ToolDefinition } from './toolSchemas';
import type { RequestObservation } from './requestObservation';
import type { TokenPricing } from './modelPricing';
import type { BillRevision } from './usageReservationState';

export interface SharedTaskBudget { id: string; limit?: number }
export interface UsageReservationTicket { requestId: string; requestDay: string; maxOutputTokens: number; budgetPricing: TokenPricing; sent?: boolean }
export class SharedTaskBudgetExceeded extends UsageBudgetUnavailable {
  readonly occupied: number;
  readonly requested: number;
  readonly limit: number;
  constructor(occupied: number, requested: number, limit: number) {
    super('storage', `同一任务共享额度不足：已占用 ¥${occupied.toFixed(6)}，本次需预占 ¥${requested.toFixed(6)}，额度 ¥${limit.toFixed(6)}；请明确续额，不能绕过其他进程的在途费用。`);
    this.occupied = occupied; this.requested = requested; this.limit = limit;
  }
}
async function snapshot(signal?: AbortSignal) {
  const budgetRaw = await abortable(readPersistentItem(USAGE_BUDGET_KEY), signal);
  const ledgerRaw = await abortable(readPersistentItem(USAGE_LEDGER_KEY), signal);
  const stateRaw = await abortable(readPersistentItem(USAGE_RESERVATIONS_KEY), signal);
  const providerRaw = await abortable(readPersistentItem('codeghost.provider-config.v1'), signal);
  return { budgetRaw, ledgerRaw, stateRaw, providerRaw, budget: parseUsageBudget(budgetRaw), ledger: parseUsageLedger(ledgerRaw), state: parseUsageReservations(stateRaw) };
}
type BudgetSnapshot = Awaited<ReturnType<typeof snapshot>>;
export async function readSharedUsageBudget() { await flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS); return snapshot(); }
export function readCachedSharedUsageBudget() {
  const budget = parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY));
  const ledger = parseUsageLedger(persistentStorage.getItem(USAGE_LEDGER_KEY));
  const state = parseUsageReservations(persistentStorage.getItem(USAGE_RESERVATIONS_KEY));
  return { budget, ledger, state };
}
async function commit(current: BudgetSnapshot): Promise<boolean> {
  const next = JSON.stringify(current.state);
  if (next.length > 8 * 1024 * 1024) throw new UsageBudgetUnavailable('storage', '共享预约簿容量不足，原记录保留。');
  return (await compareExchangePersistentSnapshot(USAGE_RESERVATIONS_KEY, current.stateRaw, next, [
    { key: USAGE_BUDGET_KEY, expected: current.budgetRaw }, { key: USAGE_LEDGER_KEY, expected: current.ledgerRaw },
    { key: 'codeghost.provider-config.v1', expected: current.providerRaw },
  ])).swapped;
}
async function mutate<T>(operation: (current: BudgetSnapshot) => T, signal?: AbortSignal): Promise<T> {
  try {
    await abortable(flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS), signal);
    for (let attempt = 0; attempt < 32; attempt++) {
      signal?.throwIfAborted();
      const current = await snapshot(signal);
      const result = operation(current);
      signal?.throwIfAborted();
      if (await commit(current)) return result;
    }
    throw new Error('共享预算并发冲突过多，请稍后重试');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof UsageBudgetUnavailable || error instanceof UsageBudgetExceeded) throw error;
    throw new UsageBudgetUnavailable('storage', '无法原子保存共享预算，已停止新请求；原预约和账本均保留，请检查本地存储。');
  }
}
export async function reserveUsageRequest(input: { providerId: string; model: string; messages: ChatMessage[]; tools: ToolDefinition[]; maxOutputTokens?: number;additionalInputTokens?:number; task?: SharedTaskBudget; signal?: AbortSignal; now?: number }): Promise<UsageReservationTicket | undefined> {
  const { signal } = input;
  signal?.throwIfAborted();
  if(input.additionalInputTokens!==undefined&&(!Number.isSafeInteger(input.additionalInputTokens)||input.additionalInputTokens<0||input.additionalInputTokens>2000000))throw new UsageBudgetUnavailable('storage','缓存额外输入预留无效，已停止新请求。');
  await abortable(flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS), signal);
  const budget = parseUsageBudget(await abortable(readPersistentItem(USAGE_BUDGET_KEY), signal));
  if (budget.daily === undefined && budget.monthly === undefined && input.task?.limit === undefined) return undefined;
  const now = input.now ?? Date.now();
  const requestId = crypto.randomUUID();
  const requestDay = endpointStatsDay(now);
  const ticket: UsageReservationTicket = { requestId, requestDay, maxOutputTokens: input.maxOutputTokens ?? 4096, budgetPricing: {} };
  await mutate(current => {
    const estimate = estimateUsageReservation(input.messages, input.tools, getPricing(input.providerId, input.model), input.maxOutputTokens,input.additionalInputTokens);
    ticket.maxOutputTokens = estimate.maxOutputTokens; ticket.budgetPricing = estimate.pricing;
    const finite = current.budget.daily !== undefined || current.budget.monthly !== undefined || input.task?.limit !== undefined;
    if (!finite) throw new UsageBudgetUnavailable('storage', '预约期间限额已变化，请重新发送。');
    const rows = evaluateSharedUsageBudget(current.budget, current.ledger, current.state, now);
    const unavailable = rows.find(row => row.unavailable);
    if (unavailable) throw new UsageBudgetUnavailable('storage', '存在缺失、估算或异常未确认费用，已暂停有限额请求；请在用量设置核对共享预约和历史费用，不能当成零费用继续。');
    for (const row of rows) {
      if (row.limit !== undefined && (row.blocked || row.occupied + estimate.amount > row.limit)) throw new UsageBudgetExceeded(row.scope, row.occupied + estimate.amount, row.limit, '共享占用及本次预占');
    }
    if (input.task) {
      if (!validBudgetIdentity(input.task.id)) throw new Error('共享任务标识无效');
      if (current.state.requests.some(row => row.taskId === input.task!.id && (row.status === 'uncertain' || row.status === 'sent' && now - row.updatedAt > 600000))) throw new UsageBudgetUnavailable('storage', '同一任务存在未确认费用，请核对后再续做。');
      if (input.task.limit !== undefined) {
        if (!validBudgetAmount(input.task.limit)) throw new Error('共享任务额度无效');
        let task = current.state.tasks.find(row => row.id === input.task!.id);
        if (!task) { task = { id: input.task.id, limit: input.task.limit }; current.state.tasks.push(task); }
        task.limit = Math.max(task.limit, input.task.limit);
        const occupied = sharedTaskOccupied(current.state, task.id, current.ledger);
        if (occupied + estimate.amount > task.limit) throw new SharedTaskBudgetExceeded(occupied, estimate.amount, task.limit);
      }
    }
    if (current.state.requests.length >= MAX_BUDGET_RECEIPTS || current.state.tasks.length > MAX_BUDGET_RECEIPTS) throw new UsageBudgetUnavailable('storage', '共享预约簿已达安全容量，已阻断而非淘汰在途金额；请导出并保留账簿后处理存储容量。');
    current.state.requests.push({ id: requestId, ...(input.task ? { taskId: input.task.id } : {}), day: requestDay, providerId: input.providerId, model: input.model,
      createdAt: now, updatedAt: now, reserved: estimate.amount, cost: 0, status: 'reserved', pricing: estimate.pricing, maxOutputTokens: estimate.maxOutputTokens, audits: [] });
  }, signal);
  if (signal?.aborted) { await releaseUnsentUsageRequest(ticket); signal.throwIfAborted(); }
  return ticket;
}
export async function markUsageRequestSent(ticket: UsageReservationTicket | undefined, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!ticket) return;
  await mutate(current => {
    const row = findReservation(current.state, ticket.requestId);
    if (row.status !== 'reserved') throw new Error('预约状态不允许重复发送');
    const rows = evaluateSharedUsageBudget(current.budget, current.ledger, current.state);
    if (rows.some(item => item.limit !== undefined && (item.unavailable || item.occupied > item.limit))) throw new UsageBudgetUnavailable('storage', '发送前额度已收紧或出现未确认费用，本次未发送；请重新核对预算。');
    row.status = 'sent'; row.updatedAt = Date.now();
  }, signal);
  ticket.sent = true;
}
export async function releaseUnsentUsageRequest(ticket: UsageReservationTicket | undefined): Promise<void> {
  if (!ticket || ticket.sent) return;
  try { await mutate(current => {
    const row = findReservation(current.state, ticket.requestId);
    if (row.status === 'reserved') { row.status = 'released'; row.cost = 0; row.updatedAt = Date.now(); }
  }); } catch { reportPersistenceIssue(USAGE_RESERVATIONS_KEY, '发送前预约未能释放，仍保留占用，请在用量设置核对；不会因此自动重发。'); }
}
export async function finishUsageRequest(ticket: UsageReservationTicket | undefined, event: RequestObservation): Promise<void> {
  if (!ticket) return;
  try {
    await mutate(current => {
      const row = findReservation(current.state, ticket.requestId);
      if (row.providerId !== event.providerId || row.model !== event.model) throw new Error('结算路由与预约不符');
      const price = event.usage || row.pricing.billingMode === 'request' ? priceTokenUsage(event.usage ?? { inputTokens: 0, outputTokens: 0 }, row.pricing) : undefined;
      const exact = event.outcome === 'success' && price?.cost !== undefined && !price.estimated;
      const fingerprint = JSON.stringify([event.outcome, event.usage?.inputTokens ?? null, event.usage?.outputTokens ?? null,
        event.usage?.cacheReadTokens ?? null, event.usage?.cacheWriteTokens ?? null, !!event.usage?.estimated, price?.cost ?? null]);
      if (row.status === 'reconciled' && row.fingerprint === fingerprint) return;
      settleReservation(row, exact ? price!.cost : undefined, fingerprint, Date.now());
      if (price?.cost !== undefined) row.cost = Math.max(row.cost, price.cost);
    });
  } catch {
    try { await mutate(current => { const row = findReservation(current.state, ticket.requestId); row.status = 'uncertain'; row.updatedAt = Date.now(); }); } catch {}
    reportPersistenceIssue(USAGE_RESERVATIONS_KEY, '请求已结束但共享结算未保存，原预占仍保留；请先核对用量，不会自动重发已完成请求。');
  }
}
function findReservation(state: UsageReservations, id: string): UsageReservation {
  const row = state.requests.find(item => item.id === id);
  if (!row) throw new Error('找不到原预算预约，禁止凭空释放金额');
  return row;
}
export async function reconcileUsageReservation(id: string, actualCost: number, reference: string, confirmedStopped: boolean, revision?: BillRevision): Promise<void> {
  if (!confirmedStopped || !validBudgetAmount(actualCost) || !reference.trim() || reference.length > 160) throw new Error('请确认请求已终止，输入有效核对金额和不含敏感信息的凭证编号');
  await mutate(current => {
    const row = findReservation(current.state, id);
    const receipt = current.ledger.budgetReceipts?.find(item => item.requestId === id);
    if (receipt && receipt.day !== row.day) throw new UsageBudgetUnavailable('storage', '台账与请求日期不一致。');
    const recordedCost = receipt?.cost ?? 0;
    const ref = reference.trim();
    const kind = revision?.kind ?? 'bill';
    const last = row.audits.at(-1)?.sequence ?? 0;
    const sequence = revision?.sequence ?? last + 1;
    const duplicate = row.audits.find(audit => audit.reference === ref);
    if (duplicate) {
      if (duplicate.cost === actualCost && (duplicate.kind ?? 'bill') === kind && (!revision || duplicate.sequence === sequence)) return;
      throw new UsageBudgetUnavailable('storage', '该凭证已有不同记录，原账单已保留。');
    }
    if (!Number.isSafeInteger(sequence) || sequence <= last || !['bill','refund'].includes(kind))
      throw new UsageBudgetUnavailable('storage', '账单序号必须高于已有记录。');
    if (row.audits.length >= 64) throw new UsageBudgetUnavailable('storage', '单请求审计记录已满，原记录保留。');
    const previousCost = row.status === 'reconciled' ? row.cost : Math.max(recordedCost, row.cost);
    if (kind === 'refund' && actualCost >= previousCost) throw new UsageBudgetUnavailable('storage', '退款后净额必须低于原金额。');
    if (kind === 'bill' && actualCost < recordedCost) throw new UsageBudgetUnavailable('storage', '金额低于原台账，请核实退款凭证并选择退款。');
    const at = Math.max(Date.now(), row.updatedAt);
    row.audits.push({ at, cost: actualCost, reference: ref, kind, sequence, previousCost, recordedCost });
    row.cost = actualCost; row.status = 'reconciled'; row.updatedAt = at;
  });
}
export async function reconcileUsageHistory(day: string, addedCost: number, reference: string, confirmed: boolean): Promise<void> {
  if (!confirmed || !validBudgetAmount(addedCost) || !reference.trim() || reference.length > 160) throw new Error('需核对全部未知费用并输入补记金额与凭证编号');
  await mutate(current => {
    const units = usageUncertainty(current.ledger, current.state).get(day) ?? 0;
    if (!units || current.state.history.length >= MAX_BUDGET_RECEIPTS) throw new Error('无可核对费用或审计记录已满');
    const previous = Math.max(0, ...current.state.history.filter(audit => audit.day === day).map(audit => audit.units));
    if (units <= previous) throw new Error('这些历史费用已经核对，不能重复补记');
    current.state.history.push({ day, units, addedCost, at: Date.now(), reference: reference.trim() });
  });
}
export async function assertUnboundedUsageRequest(signal: AbortSignal | undefined, label: string): Promise<void> {
  await abortable(flushPersistentKv(USAGE_BUDGET_STORAGE_KEYS), signal);
  const budget = parseUsageBudget(await abortable(readPersistentItem(USAGE_BUDGET_KEY), signal));
  if (budget.daily !== undefined || budget.monthly !== undefined || budget.task !== undefined) throw new UsageBudgetUnavailable('storage', `${label}无法给出可靠的预占金额，有限额度下已阻断；请使用已定价文本模型，或明确取消相应限额。`);
}
export function usageReservationMetadata(ticket?: Pick<RequestObservation, 'requestId' | 'requestDay' | 'budgetPricing' | 'retryAttempt'>): Pick<RequestObservation, 'requestId' | 'requestDay' | 'budgetPricing' | 'retryAttempt'> {
  return { ...(ticket?.retryAttempt !== undefined ? { retryAttempt: ticket.retryAttempt } : {}), ...(ticket?.requestId ? { requestId: ticket.requestId, requestDay: ticket.requestDay, budgetPricing: ticket.budgetPricing ? { ...ticket.budgetPricing } : undefined } : {}) };
}
export { reservationCharge };
