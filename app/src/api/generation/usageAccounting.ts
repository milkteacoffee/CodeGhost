import { recordUsage, USAGE_LEDGER_KEY } from '../usageLedger';
import { reportPersistenceIssue } from '../persistentKv';
import { getProviderOverride, saveProviderOverride } from '../providerConfigStore';
import type { RequestObservation } from '../requestObservation';
import { priceTokenUsage, type ModelPrice } from '../modelPricing';
import type { TokenUsage } from '../tokenUsage';
import type { CacheObservation } from '../cacheTelemetry';

export function generationAccountedCost(pricing: ModelPrice | undefined, usage: TokenUsage | undefined, estimate?: number, currency?: string) {
  const tokens = pricing?.billingMode === 'tokens';
  const priced = pricing?.billingMode === 'request' || tokens && usage
    ? priceTokenUsage(usage ?? { inputTokens: 0, outputTokens: 0 }, pricing) : undefined;
  return { estimate: tokens || pricing?.billingMode === 'request' ? priced?.cost : estimate,
    currency: tokens || pricing?.billingMode === 'request' ? pricing?.currency : currency };
}

export function accountGenerationLedger(input: {
  providerId: string;
  model: string;
  outcome: 'success' | 'failure' | 'cancelled';
  sessionId?: string;
  estimate?: number;
  currency?: string;
  usage?: TokenUsage;
  cache?: CacheObservation;
  modelType?: RequestObservation['modelType'];
}): void {
  const mediaCost = input.estimate !== undefined && ['CNY', 'USD'].includes(input.currency ?? '')
    ? { amount: input.estimate, currency: input.currency as 'CNY' | 'USD' } : undefined;
  let attemptId:string|undefined;
  try { attemptId=crypto.randomUUID(); } catch { /* 审计身份不可用不妨碍财务记录，不补造固定ID。 */ }
  const event: RequestObservation = {
    providerId: input.providerId, model: input.model, modelType: input.modelType, probe: false, outcome: input.outcome, durationMs: 0,
    usage: input.usage ? { ...input.usage, estimated: true } : { inputTokens: 0, outputTokens: 0, estimated: true }, mediaCost,
    audit: { attemptId, selectedProviderId: input.providerId, selectedModel: input.model, providerId: input.providerId, model: input.model,
      routeReason: 'selected', outcome: input.outcome, retryAttempt: 0, ...(input.cache ? { cache: input.cache } : {}) },
  };
  try {
    recordUsage(event, 'generation', input.sessionId);
    if (input.outcome === 'success' && mediaCost?.currency === 'CNY') {
      const provider = getProviderOverride(input.providerId);
      if (provider.balance !== undefined && (provider.balanceCurrency ?? 'CNY') === 'CNY') {
        saveProviderOverride(input.providerId, { balance: Math.max(0, provider.balance - mediaCost.amount) });
      }
    }
  } catch {
    reportPersistenceIssue(USAGE_LEDGER_KEY, '本次生成用量或本地余额未完整保存，请核对账本；不会自动重试生成');
  }
}
