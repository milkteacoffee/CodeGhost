import { restoreRequestAudit, type RequestAudit } from './requestAudit';
export interface UsageBudgetReceipt { requestId: string; day: string; cost: number; uncertaintyUnits: number; audit?: RequestAudit }
export const MAX_BUDGET_RECEIPTS = 16384;
export const validBudgetIdentity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
export const validBudgetAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
export function validBudgetDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}
export function parseBudgetReceipts(value: unknown): UsageBudgetReceipt[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_BUDGET_RECEIPTS) throw new Error('预算回执结构损坏或超过容量');
  const seen = new Set<string>();
  return value.map(row => {
    if (!row || !validBudgetIdentity(row.requestId) || seen.has(row.requestId) || !validBudgetDay(row.day)
      || !validBudgetAmount(row.cost) || !Number.isSafeInteger(row.uncertaintyUnits) || row.uncertaintyUnits < 0 || row.uncertaintyUnits > 3) throw new Error('预算回执损坏');
    seen.add(row.requestId);
    return { requestId: row.requestId, day: row.day, cost: row.cost, uncertaintyUnits: row.uncertaintyUnits,
      ...(row.audit ? { audit: restoreRequestAudit(row.audit) } : {}) };
  });
}
