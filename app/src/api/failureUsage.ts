import { endpointStatsDay } from './providerStats';
import type { UsageLedger } from './usageLedger';

/** Subtotal of recorded attempts, not an extra fee added to total cost. */
export function summarizeFailureUsage(ledger: UsageLedger, days: number, now = Date.now()) {
  const today = Date.parse(`${endpointStatsDay(now)}T00:00:00Z`);
  const result = { cost: 0, unknownRequests: 0, retryRequests: 0 };
  for (const row of ledger.entries) {
    const age = (today - Date.parse(`${row.day}T00:00:00Z`)) / 86400000;
    if (age < 0 || age >= days) continue;
    result.cost += row.failureRetryCost ?? 0;
    result.unknownRequests += row.failureRetryUnknownRequests ?? row.failures + row.cancelledRequests;
    result.retryRequests += row.retryRequests ?? 0;
  }
  return result;
}
