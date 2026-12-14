import { restoreContextEpoch, type ContextEpoch } from './contextEpoch';
import { restoreCacheRequestPerformance, type CacheRequestPerformance } from './cachePolicyGuard';
import { restoreCachePolicyAudit, type CachePolicyAudit } from './modelCachePolicy';
import { restoreCacheObservation, type CacheObservation } from './cacheTelemetry';
import { restoreCachePrefix, type CachePrefixObservation } from './cachePrefix';
import type { RequestObservation } from './requestObservation';
import { redactCredentialText } from './credentialRedaction';

export interface RequestAudit {
  /** 本次准备使用的显式对象摘要与保守预留；不代表服务实际命中或额外费用。 */
  explicitCache?: {revision:1;provider:'gemini';objectDigest:string;reservedInputTokens:number};
  performance?: CacheRequestPerformance;
  contextEpoch?: ContextEpoch;
  cachePolicy?: CachePolicyAudit;
  cache?: CacheObservation;
  cachePrefix?: CachePrefixObservation;
  taskId?: string; attemptId?: string; sessionId?: string; purpose?: string;
  selectedProviderId: string; selectedModel: string; providerId: string; model: string;
  routeReason: 'selected' | 'retry' | 'model-fallback' | 'provider-fallback';
  reportedModel?: string; providerReceiptId?: string; reasoning?: string;
  rawTokens?: Record<string, number>;
  outcome: RequestObservation['outcome']; retryAttempt: number;
  pricing?: import('./modelPricing').TokenPricing & { currency?: 'CNY' | 'USD' };
}
const text = (v: unknown) => typeof v === 'string' && v.length <= 256 ? redactCredentialText(v) : undefined;
export function rawProviderTokens(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object') return;
  const source=value as Record<string, unknown>, out: Record<string, number>={};
  for (const key of ['prompt_tokens','completion_tokens','input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','cached_tokens',
    'promptTokenCount','candidatesTokenCount','thoughtsTokenCount','toolUsePromptTokenCount','cachedContentTokenCount','totalTokenCount']) {
    if (Number.isSafeInteger(source[key]) && (source[key] as number) >= 0) out[key.replace(/[A-Z]/g,letter=>'_'+letter.toLowerCase())]=source[key] as number;
  }
  const detailsName = source.prompt_tokens_details !== undefined ? 'prompt_tokens_details' : 'input_tokens_details';
  const details = source[detailsName];
  if (details && typeof details === 'object') {
    const cached=(details as Record<string, unknown>).cached_tokens;
    if (Number.isSafeInteger(cached) && (cached as number)>=0) out.cached_tokens=cached as number;
  }
  if (details && typeof details === 'object') for (const key of ['cache_creation_input_tokens','cache_write_tokens']) {
    const value=(details as Record<string,unknown>)[key];
    if (Number.isSafeInteger(value) && (value as number)>=0) out[detailsName+'_'+key]=value as number;
  }
  const partition=source.cache_creation;
  if (partition && typeof partition==='object') for (const key of ['ephemeral_5m_input_tokens','ephemeral_1h_input_tokens']) {
    const value=(partition as Record<string,unknown>)[key];
    if (Number.isSafeInteger(value) && (value as number)>=0) out['cache_creation_'+key]=value as number;
  }
  return Object.keys(out).length ? out : undefined;
}
export function restoreRequestAudit(value: unknown): RequestAudit | undefined {
  if (!value || typeof value !== 'object') return;
  const v=value as RequestAudit;
  if (![v.selectedProviderId,v.selectedModel,v.providerId,v.model].every(item=>Boolean(text(item)))
    || !['selected','retry','model-fallback','provider-fallback'].includes(v.routeReason)
    || !['success','failure','cancelled'].includes(v.outcome) || !Number.isSafeInteger(v.retryAttempt) || v.retryAttempt<0) return;
  const rawTokens=v.rawTokens && Object.fromEntries(Object.entries(v.rawTokens).filter(([k,n])=>/^[a-z_]{1,48}$/.test(k)&&Number.isSafeInteger(n)&&n>=0));
  const contextEpoch=restoreContextEpoch(v.contextEpoch);
  const performance=restoreCacheRequestPerformance(v.performance);
  const cachePolicy=restoreCachePolicyAudit(v.cachePolicy);
  const cache=restoreCacheObservation(v.cache);
  const cachePrefix=restoreCachePrefix(v.cachePrefix);
  const binding=v.explicitCache,explicitCache=binding?.revision===1&&binding.provider==='gemini'
    &&typeof binding.objectDigest==='string'&&/^[a-f0-9]{64}$/.test(binding.objectDigest)
    &&Number.isSafeInteger(binding.reservedInputTokens)&&binding.reservedInputTokens>0&&binding.reservedInputTokens<=2000000
    ? {revision:1 as const,provider:'gemini' as const,objectDigest:binding.objectDigest,reservedInputTokens:binding.reservedInputTokens}:undefined;
  const p=v.pricing, pricing=p && typeof p==='object' ? {
    ...Object.fromEntries(['inputPerMillion','outputPerMillion','cacheReadPerMillion','cacheWritePerMillion','multiplier','requestPrice']
      .filter(k=>Number.isFinite(p[k as keyof typeof p])&&Number(p[k as keyof typeof p])>=0).map(k=>[k,p[k as keyof typeof p]])),
    ...(['tokens','media','request'].includes(p.billingMode??'')?{billingMode:p.billingMode}:{}),
    ...(['CNY','USD'].includes(p.currency??'')?{currency:p.currency}:{}),
  } : undefined;
  return { selectedProviderId:text(v.selectedProviderId)!,selectedModel:text(v.selectedModel)!,providerId:text(v.providerId)!,model:text(v.model)!,
    routeReason:v.routeReason,outcome:v.outcome,retryAttempt:v.retryAttempt,
    ...Object.fromEntries(['taskId','attemptId','sessionId','purpose','reportedModel','providerReceiptId','reasoning'].map(k=>[k,text(v[k as keyof RequestAudit])]).filter(([,v])=>v!==undefined)),
    ...(rawTokens?{rawTokens}:{}),...(pricing?{pricing}:{}),...(cache?{cache}:{}),...(cachePrefix?{cachePrefix}:{}),...(cachePolicy?{cachePolicy}:{}),...(contextEpoch?{contextEpoch}:{}),...(performance?{performance}:{}),...(explicitCache?{explicitCache}:{}) };
}
export function auditForObservation(event: RequestObservation, purpose: string, sessionId?: string): RequestAudit {
  return restoreRequestAudit({ selectedProviderId:event.providerId,selectedModel:event.model,providerId:event.providerId,model:event.model,
    routeReason:(event.retryAttempt??0)>0?'retry':'selected',...event.audit,outcome:event.outcome,retryAttempt:event.retryAttempt??0,
    sessionId,purpose,pricing:event.budgetPricing })!;
}
