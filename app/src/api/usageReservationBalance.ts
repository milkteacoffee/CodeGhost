import type { UsageBudget } from './usageBudget';
import { evaluateUsageBudget } from './usageBudget';
import type { UsageLedger } from './usageLedger';
import { endpointStatsDay } from './providerStats';
import { confirmedRefund, reservationCharge, type UsageReservations } from './usageReservationState';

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

export function reconciliationCoverage(state: UsageReservations, ledger: UsageLedger) {
  const receipts = new Map(ledger.budgetReceipts?.map(item => [item.requestId, item]));
  let total = 0, confirmed = 0, conflicts = 0;
  for (const row of state.requests) {
    if (row.status === 'reserved' || row.status === 'released') continue;
    total++;
    const audit = row.audits.at(-1);
    if (!audit) continue;
    const receipt = receipts.get(row.id);
    if (row.status !== 'reconciled' || audit.cost !== row.cost ||
        (receipt && (receipt.day !== row.day || (receipt.cost > row.cost && !confirmedRefund(row, receipt))))) {
      conflicts++;
    } else confirmed++;
  }
  return { total, confirmed, conflicts, percent: total ? Math.floor(confirmed * 100 / total) : null };
}

export function evaluateSharedUsageBudget(budget: UsageBudget, ledger: UsageLedger, state: UsageReservations, now = Date.now()) {
  const today = endpointStatsDay(now);
  const receipts = new Map((ledger.budgetReceipts ?? []).map(row => [row.requestId, row]));
  const uncertainty = usageUncertainty(ledger, state);
  const pendingHistory = [...uncertainty].filter(([day, units]) => day <= today && day.slice(0, 7) === today.slice(0, 7)
    && units > Math.max(0, ...state.history.filter(audit => audit.day === day).map(audit => audit.units)));
  const unresolved = state.requests.filter(row => row.status === 'uncertain' || (row.status === 'sent' && now - row.updatedAt > 600000));
  return evaluateUsageBudget(budget, ledger, now, state).map(row => {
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
  const receipts = new Map((ledger?.budgetReceipts ?? []).map(row => [row.requestId, row]));
  return state.requests.filter(row => row.taskId === id).reduce((sum, row) => {
    const receipt = receipts.get(row.id);
    return sum + (confirmedRefund(row, receipt) ? row.cost : Math.max(reservationCharge(row), receipt?.cost ?? 0));
  }, 0);
}
