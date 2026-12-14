import { PRICING_FIELDS, type TokenPricing } from './modelPricing';
import { MAX_BUDGET_RECEIPTS, validBudgetAmount, validBudgetDay, validBudgetIdentity } from './usageBudgetReceipt';

export const USAGE_RESERVATIONS_KEY = 'codeghost.usage-reservations.v1';
export type ReservationStatus = 'reserved' | 'sent' | 'settled' | 'uncertain' | 'reconciled' | 'released';
export interface BudgetAudit { at: number; cost: number; reference: string }
export interface UsageReservation {
  id: string; taskId?: string; day: string; providerId: string; model: string;
  createdAt: number; updatedAt: number; reserved: number; cost: number;
  status: ReservationStatus; pricing: TokenPricing; maxOutputTokens: number;
  fingerprint?: string; audits: BudgetAudit[];
}
export interface BudgetHistoryAudit { day: string; units: number; addedCost: number; at: number; reference: string }
export interface UsageReservations { version: 1; requests: UsageReservation[]; tasks: Array<{ id: string; limit: number }>; history: BudgetHistoryAudit[] }
export const emptyUsageReservations = (): UsageReservations => ({ version: 1, requests: [], tasks: [], history: [] });
const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime());
const validReference = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 160;

export function parseUsageReservations(raw: string | null): UsageReservations {
  if (raw === null) return emptyUsageReservations();
  if (raw.length > 8 * 1024 * 1024) throw new Error('共享预约簿超过容量');
  const value = JSON.parse(raw) as UsageReservations;
  if (!value || value.version !== 1 || !Array.isArray(value.requests) || value.requests.length > MAX_BUDGET_RECEIPTS
    || !Array.isArray(value.tasks) || value.tasks.length > MAX_BUDGET_RECEIPTS || !Array.isArray(value.history) || value.history.length > MAX_BUDGET_RECEIPTS) throw new Error('共享预约簿结构损坏');
  const seen = new Set<string>();
  const requests = value.requests.map(row => {
    if (!row || !validBudgetIdentity(row.id) || seen.has(row.id) || (row.taskId !== undefined && !validBudgetIdentity(row.taskId))
      || !validBudgetDay(row.day) || !validBudgetIdentity(row.providerId) || !validBudgetIdentity(row.model)
      || !validTime(row.createdAt) || !validTime(row.updatedAt) || row.updatedAt < row.createdAt
      || !validBudgetAmount(row.reserved) || !validBudgetAmount(row.cost) || !['reserved', 'sent', 'settled', 'uncertain', 'reconciled', 'released'].includes(row.status)
      || !Number.isSafeInteger(row.maxOutputTokens) || row.maxOutputTokens < 1 || row.maxOutputTokens > 1000000
      || !row.pricing || typeof row.pricing !== 'object' || Array.isArray(row.pricing)
      || PRICING_FIELDS.some(key => row.pricing[key] !== undefined && !validBudgetAmount(row.pricing[key]))
      || (row.pricing.billingMode !== undefined && !['tokens', 'request'].includes(row.pricing.billingMode))
      || (row.pricing.billingMode === 'request' ? !validBudgetAmount(row.pricing.requestPrice) : row.pricing.inputPerMillion === undefined || row.pricing.outputPerMillion === undefined)
      || (row.pricing.multiplier ?? 1) <= 0
      || (row.fingerprint !== undefined && (typeof row.fingerprint !== 'string' || row.fingerprint.length > 512))
      || !Array.isArray(row.audits) || row.audits.length > 64) throw new Error('共享预约记录损坏');
    seen.add(row.id);
    const audits = row.audits.map(audit => {
      if (!audit || !validTime(audit.at) || !validBudgetAmount(audit.cost) || !validReference(audit.reference)) throw new Error('结算审计记录损坏');
      return { at: audit.at, cost: audit.cost, reference: audit.reference };
    });
    return { id: row.id, ...(row.taskId ? { taskId: row.taskId } : {}), day: row.day, providerId: row.providerId, model: row.model,
      createdAt: row.createdAt, updatedAt: row.updatedAt, reserved: row.reserved, cost: row.cost, status: row.status,
      pricing: { ...Object.fromEntries(PRICING_FIELDS.filter(key => row.pricing[key] !== undefined).map(key => [key, row.pricing[key]])),
        ...(row.pricing.billingMode ? { billingMode: row.pricing.billingMode } : {}),
        ...(row.pricing.billingMode === 'request' ? { requestPrice: row.pricing.requestPrice } : {}) },
      maxOutputTokens: row.maxOutputTokens, ...(row.fingerprint !== undefined ? { fingerprint: row.fingerprint } : {}), audits };
  });
  const taskIds = new Set<string>();
  const tasks = value.tasks.map(task => {
    if (!task || !validBudgetIdentity(task.id) || taskIds.has(task.id) || !validBudgetAmount(task.limit)) throw new Error('共享任务额度损坏');
    taskIds.add(task.id);
    return { id: task.id, limit: task.limit };
  });
  const history = value.history.map(audit => {
    if (!audit || !validBudgetDay(audit.day) || !Number.isSafeInteger(audit.units) || audit.units < 0
      || !validBudgetAmount(audit.addedCost) || !validTime(audit.at) || !validReference(audit.reference)) throw new Error('历史费用核对记录损坏');
    return { day: audit.day, units: audit.units, addedCost: audit.addedCost, at: audit.at, reference: audit.reference };
  });
  return { version: 1, requests, tasks, history };
}

export function reservationCharge(row: UsageReservation): number {
  return ['reserved', 'sent', 'uncertain'].includes(row.status) ? Math.max(row.reserved, row.cost) : row.cost;
}

export function settleReservation(row: UsageReservation, cost: number | undefined, fingerprint: string, now: number): void {
  if (row.status === 'released') {
    row.status = 'uncertain';
  } else if (row.status === 'reconciled') {
    if (cost === row.cost) return;
    row.status = 'uncertain';
  } else if (row.fingerprint === fingerprint) return;
  else if (row.fingerprint !== undefined) row.status = 'uncertain';
  else row.status = cost === undefined ? 'uncertain' : 'settled';
  row.cost = Math.max(row.cost, cost ?? 0);
  row.fingerprint = fingerprint;
  row.updatedAt = Math.max(now, row.updatedAt);
}
