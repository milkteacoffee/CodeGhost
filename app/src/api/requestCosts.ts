import { getPricing } from './providerConfig';
import { priceTokenUsage } from './modelPricing';
import type { RequestObservation } from './requestObservation';

export interface RequestCosts {
  cost: number; requests: number; unknownRequests: number; retryRequests: number;
  failureRetryCost: number; failureRetryUnknownRequests: number;
}
const errors = new WeakMap<object, RequestCosts>();
export function restoreRequestCosts(value: unknown): RequestCosts | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as RequestCosts;
  if (!['requests', 'unknownRequests', 'retryRequests', 'failureRetryUnknownRequests'].every(key => {
    const n = v[key as keyof RequestCosts]; return Number.isSafeInteger(n) && n >= 0;
  }) || !Number.isFinite(v.cost) || v.cost < 0 || !Number.isFinite(v.failureRetryCost) || v.failureRetryCost < 0
    || v.failureRetryCost > v.cost + 1e-10 * Math.max(1, v.cost) || v.unknownRequests > v.requests
    || v.retryRequests > v.requests || v.failureRetryUnknownRequests > v.unknownRequests) return;
  return { cost: v.cost, requests: v.requests, unknownRequests: v.unknownRequests, retryRequests: v.retryRequests,
    failureRetryCost: v.failureRetryCost, failureRetryUnknownRequests: v.failureRetryUnknownRequests };
}
export function rememberErrorRequestCosts(error: unknown, value: RequestCosts) { if (error && typeof error === 'object') errors.set(error, value); }
export function errorRequestCosts(error: unknown) { return error && typeof error === 'object' ? errors.get(error) : undefined; }
export function createRequestCostTracker() {
  const total: RequestCosts = { cost: 0, requests: 0, unknownRequests: 0, retryRequests: 0, failureRetryCost: 0, failureRetryUnknownRequests: 0 };
  const seen = new Set<string>();
  return {
    observe(event: RequestObservation) {
      if (event.requestId && seen.has(event.requestId)) return;
      if (event.requestId) seen.add(event.requestId);
      total.requests++;
      const retry = (event.retryAttempt ?? 0) > 0;
      if (retry) total.retryRequests++;
      let cost: number | undefined;
      let estimated = true;
      try {
        if (event.usage) {
          const result = priceTokenUsage(event.usage, event.budgetPricing ?? getPricing(event.providerId, event.model));
          cost = result.cost; estimated = Boolean(event.usage.estimated || result.estimated);
        }
      } catch { /* Keep uncertainty; never turn missing pricing into a zero-cost receipt. */ }
      if (cost !== undefined) total.cost += cost;
      const unknown = cost === undefined || estimated;
      if (unknown) total.unknownRequests++;
      if (retry || event.outcome !== 'success') {
        if (cost !== undefined) total.failureRetryCost += cost;
        if (unknown) total.failureRetryUnknownRequests++;
      }
    },
    snapshot: (): RequestCosts => ({ ...total }),
  };
}
