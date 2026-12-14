import type { UsageBudget } from './usageBudget';
import { evaluateUsageBudget } from './usageBudget';
import type { UsageLedger } from './usageLedger';
import { endpointStatsDay } from './providerStats';
import { reservationCharge, type UsageReservations } from './usageReservationState';

export function usageUncertainty(ledger: UsageLedger, state: UsageReservations): Map<string, number> {
  const units = new Map<string, number>();
  for (const row of ledger.entries) units.set(row.day, (units.get(row.day) ?? 0) + row.failures + row.cancelledRequests + row.unpricedRequests + row.estimatedRequests);
  for (const row of ledger.budgetCarry?.days ?? []) units.set(row.day, (units.get(row.day) ?? 0) + (row.uncertaintyUnits ?? row.requests * 3));
  const covered = new Set(state.requests.map(row => row.id));
  for (const receipt of ledger.budgetReceipts ?? []) {
    if (covered.has(receipt.requestId)) units.set(receipt.day, (units.get(receipt.day) ?? 0) - receipt.uncertaintyUnits);
  }
  return new Map([...units].map(([day, count]) => [day, Math.max(0, count)]));
}

export function evaluateSharedUsageBudget(budget: UsageBudget, ledger: UsageLedger, state: UsageReservations, now = Date.now()) {
  const today = endpointStatsDay(now);
  const receipts = new Map((ledger.budgetReceipts ?? []).map(row => [row.requestId, row]));
  const uncertainty = usageUncertainty(ledger, state);
  const pendingHistory = [...uncertainty].filter(([day, units]) => day <= today && day.slice(0, 7) === today.slice(0, 7)
    && units > Math.max(0, ...state.history.filter(audit => audit.day === day).map(audit => audit.units)));
  const unresolved = state.requests.filter(row => row.status === 'uncertain' || (row.status === 'sent' && now - row.updatedAt > 600000));
  return evaluateUsageBudget(budget, ledger, now).map(row => {
    const matches = (day: string) => row.scope === 'daily' ? day === today : day.slice(0, 7) === today.slice(0, 7) && day <= today;
    let reserved = 0;
    let additional = 0;
    for (const request of state.requests) {
      if (!matches(request.day)) continue;
      const recorded = receipts.get(request.id)?.cost ?? 0;
      const charge = Math.max(0, reservationCharge(request) - recorded);
      if (['reserved', 'sent', 'uncertain'].includes(request.status)) reserved += charge; else additional += charge;
    }
    additional += state.history.filter(audit => matches(audit.day)).reduce((sum, audit) => sum + audit.addedCost, 0);
    const spent = row.spent + additional;
    const occupied = spent + reserved;
    if (!Number.isFinite(occupied) || occupied > Number.MAX_SAFE_INTEGER) throw new Error('共享预算累计超出安全范围');
    const unavailable = row.unavailable || row.limit !== undefined && (unresolved.length > 0 || pendingHistory.length > 0);
    return { ...row, spent, reserved, occupied, unresolved: unresolved.length, pendingHistory, unavailable,
      blocked: row.limit !== undefined && occupied >= row.limit,
      near: !unavailable && row.limit !== undefined && row.limit > 0 && occupied >= row.limit * 0.8 && occupied < row.limit };
  });
}

export function sharedTaskOccupied(state: UsageReservations, id: string, ledger?: UsageLedger): number {
  const receipts = new Map((ledger?.budgetReceipts ?? []).map(row => [row.requestId, row.cost]));
  return state.requests.filter(row => row.taskId === id).reduce((sum, row) => sum + Math.max(reservationCharge(row), receipts.get(row.id) ?? 0), 0);
}
