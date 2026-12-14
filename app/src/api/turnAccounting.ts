import type { AgentRunResult } from './agentTypes';
import { applyUsageCost, buildFailoverCandidates } from './providerConfig';

export function getTurnProviderSnapshot(providerId: string, model: string): { hasAuthorizedFallback: boolean } {
  return { hasAuthorizedFallback: buildFailoverCandidates(providerId, model)
    .some(candidate => candidate.providerId !== providerId) };
}

export function accountTurnUsage(result: AgentRunResult): {
  totalCost: number; lowBalances: Map<string, number>;
} {
  const routes = result.usageByRoute?.length ? result.usageByRoute
    : [{ providerId: result.providerId, model: result.model, ...result.usage }];
  let totalCost = 0;
  const lowBalances = new Map<string, number>();
  for (const route of routes) {
    const billing = applyUsageCost(route.providerId, route.model, route.inputTokens, route.outputTokens, route);
    totalCost += billing.cost;
    if (billing.lowBalance && billing.balance !== undefined) {
      lowBalances.set(route.providerId, billing.balance);
    }
  }
  return { totalCost, lowBalances };
}
