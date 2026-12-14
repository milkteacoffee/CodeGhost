import type { TokenUsage } from './tokenUsage';

export interface TokenPricing {
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheWritePerMillion?: number;
  cacheReadPerMillion?: number;
  multiplier?: number;
  billingMode?: 'tokens' | 'media' | 'request';
  requestPrice?: number;
}

export interface MediaPricing {
  currency: 'CNY' | 'USD';
  amount: number;
  unit: 'artifact' | '1000-characters' | 'second';
  multiplier?: number;
}

export interface ModelPrice extends TokenPricing {
  currency: string;
  media?: MediaPricing | null;
}

export const PRICING_FIELDS = ['inputPerMillion', 'outputPerMillion', 'cacheWritePerMillion', 'cacheReadPerMillion', 'multiplier'] as const;
export type PricingDraft = Record<typeof PRICING_FIELDS[number], string> & {
  mediaAmount?: string; mediaUnit?: MediaPricing['unit']; mediaCurrency?: MediaPricing['currency'];
  billingMode?: TokenPricing['billingMode']; requestPrice?: string;
};

export function toPricingDraft(pricing?: TokenPricing & { media?: MediaPricing | null }): PricingDraft {
  if (pricing?.multiplier === undefined && pricing?.media?.multiplier !== undefined) {
    pricing = { ...pricing, multiplier: pricing.media.multiplier };
  }
  return { ...Object.fromEntries(PRICING_FIELDS.map(key => [key, pricing?.[key] === undefined ? '' : String(pricing[key])])),
    ...(pricing?.billingMode ? { billingMode: pricing.billingMode } : {}),
    ...(pricing?.requestPrice !== undefined ? { requestPrice: String(pricing.requestPrice) } : {}),
    ...(pricing?.media ? { mediaAmount: String(pricing.media.amount), mediaUnit: pricing.media.unit, mediaCurrency: pricing.media.currency }
      : pricing?.media === null ? { mediaAmount: '' } : {}) } as PricingDraft;
}

export function parsePricingDraft(draft: PricingDraft): ModelPrice | undefined {
  const pricing: ModelPrice = { currency: 'CNY' };
  if (draft.billingMode !== undefined) {
    if (!['tokens', 'media', 'request'].includes(draft.billingMode)) throw new Error('无效的计费方式');
    pricing.billingMode = draft.billingMode;
  }
  if (draft.requestPrice?.trim()) {
    const price = Number(draft.requestPrice);
    if (!Number.isFinite(price) || price < 0 || price > 10000) throw new Error('按次单价须为 0 至 10000 的有限数值');
    pricing.requestPrice = price;
  }
  for (const key of PRICING_FIELDS) {
    const text = draft[key].trim();
    if (!text) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0 || (key === 'multiplier' && value === 0)) {
      throw new Error(key === 'multiplier' ? '模型倍率必须为大于 0 的有限数值' : 'Token 单价必须为非负有限数值，未知时请留空');
    }
    pricing[key] = value;
  }
  if (draft.mediaAmount?.trim()) {
    const amount = Number(draft.mediaAmount);
    const unit = draft.mediaUnit ?? 'artifact';
    const currency = draft.mediaCurrency ?? 'CNY';
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000
      || !['artifact', '1000-characters', 'second'].includes(unit) || !['CNY', 'USD'].includes(currency)) {
      throw new Error('媒体单价须为 0 至 10000 的有限数值，并选择有效单位和币种');
    }
    pricing.media = { amount, currency, unit };
  } else if (draft.mediaAmount !== undefined) pricing.media = null;
  return pricing.media !== undefined || pricing.billingMode !== undefined || pricing.requestPrice !== undefined || PRICING_FIELDS.some(key => pricing[key] !== undefined) ? pricing : undefined;
}

export function priceTokenUsage(usage: TokenUsage, pricing?: TokenPricing | null): { cost?: number; estimated: boolean } {
  const unknown = { estimated: Boolean(usage.estimated) };
  if (!pricing) return unknown;
  if (pricing.billingMode === 'request') {
    const cost = (pricing.requestPrice ?? NaN) * (pricing.multiplier ?? 1);
    return Number.isFinite(cost) && cost >= 0 && (pricing.multiplier ?? 1) > 0 ? { cost, estimated: true } : unknown;
  }
  if (pricing.billingMode === 'media') return unknown;
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  if (![usage.inputTokens, usage.outputTokens, read, write].every(value => Number.isSafeInteger(value) && value >= 0)
    || read + write > usage.inputTokens) return unknown;
  const multiplier = pricing.multiplier ?? 1;
  if (!Number.isFinite(multiplier) || multiplier <= 0
    || PRICING_FIELDS.some(key => pricing[key] !== undefined && (!Number.isFinite(pricing[key]) || pricing[key]! < 0))) return unknown;
  let cost = 0;
  let estimated = Boolean(usage.estimated);
  for (const [tokens, rate] of [
    [usage.inputTokens - read - write, pricing.inputPerMillion],
    [usage.outputTokens, pricing.outputPerMillion],
    [read, pricing.cacheReadPerMillion ?? pricing.inputPerMillion],
    [write, pricing.cacheWritePerMillion ?? pricing.inputPerMillion],
  ] as const) {
    if (!tokens) continue;
    if (rate === undefined) return unknown;
    cost += tokens * rate / 1_000_000;
  }
  if ((read > 0 && pricing.cacheReadPerMillion === undefined) || (write > 0 && pricing.cacheWritePerMillion === undefined)) estimated = true;
  cost *= multiplier;
  return Number.isFinite(cost) ? { cost, estimated } : unknown;
}
