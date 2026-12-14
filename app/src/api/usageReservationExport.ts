import { parseUsageReservations } from './usageReservationState';
import type { UsageReservations } from './usageReservationState';
import { reportIdentity } from './reportIdentity';

export function exportUsageReservations(input: UsageReservations): string {
  const state = parseUsageReservations(JSON.stringify(input));
  const request = reportIdentity();
  const task = reportIdentity();
  const provider = reportIdentity();
  const model = reportIdentity();
  const report = { version: 1, identityMode: 'report-local-anonymous',
    budgetBasis: 'local-estimated-reservation-not-provider-billing-cap',
    requests: state.requests.map(row => ({ request: request(row.id), task: row.taskId ? task(row.taskId) : null,
      provider: provider(row.providerId), model: model(row.model), day: row.day, createdAt: row.createdAt, updatedAt: row.updatedAt,
      reserved: row.reserved, cost: row.cost, status: row.status, maxOutputTokens: row.maxOutputTokens, pricing: row.pricing,
      audits: row.audits.map(({ at, cost, kind, sequence, previousCost, recordedCost }, index) =>
        ({ audit: index + 1, at, cost, kind, sequence, previousCost, recordedCost })) })),
    tasks: state.tasks.map(row => ({ task: task(row.id), limit: row.limit })),
    history: state.history.map((audit, index) => ({ audit: index + 1, day: audit.day, units: audit.units, addedCost: audit.addedCost, at: audit.at })),
  };
  return JSON.stringify(report, null, 2) + '\n';
}
