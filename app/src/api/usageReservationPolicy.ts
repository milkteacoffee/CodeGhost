import { PRICING_FIELDS, type TokenPricing } from './modelPricing';
import { UsageBudgetUnavailable } from './usageBudget';
import type { ModelPricing } from './providerConfig';
import type { ChatMessage } from './chat';
import type { ToolDefinition } from './toolSchemas';
import { validBudgetAmount } from './usageBudgetReceipt';

export function estimateUsageReservation(messages: ChatMessage[], tools: ToolDefinition[], pricing: ModelPricing | null, maxOutputTokens = 4096,additionalInputTokens=0) {
  const deny = (detail: string): never => { throw new UsageBudgetUnavailable('storage', detail); };
  if (!pricing || pricing.currency !== 'CNY' || pricing.billingMode === 'media'
    || PRICING_FIELDS.some(key => pricing[key] !== undefined && !validBudgetAmount(pricing[key])) || (pricing.multiplier ?? 1) <= 0) {
    return deny('有限额度需要已保存的人民币输入/输出单价及有效倍率；未知价格不能按零费用准入，请先在模型中心配置价格。');
  }
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 1000000) return deny('输出 token 限制无效，无法预约预算。');
  if(!Number.isSafeInteger(additionalInputTokens)||additionalInputTokens<0||additionalInputTokens>2000000)return deny('缓存额外输入预留无效，无法预约预算。');
  if (pricing.billingMode === 'request') {
    if (!validBudgetAmount(pricing.requestPrice)) return deny('按次计费须配置有效的人民币请求单价。');
    const amount = Math.ceil(pricing.requestPrice * (pricing.multiplier ?? 1) * 100000000) / 100000000;
    if (!validBudgetAmount(amount)) return deny('单次请求预占金额超出安全范围。');
    return { amount, maxOutputTokens, pricing: { billingMode: 'request' as const, requestPrice: pricing.requestPrice, multiplier: pricing.multiplier } };
  }
  if (pricing.inputPerMillion === undefined || pricing.outputPerMillion === undefined) return deny('有限额度需要已保存的人民币输入/输出单价。');
  if (messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type !== 'text'))) {
    return deny('多模态输入尚无可靠的本地预占估计，有限额度下已阻断；请先转为文本，或明确取消对应限额后使用。');
  }
  const inputTokens = new TextEncoder().encode(JSON.stringify({ messages, tools })).length + messages.length * 64 + 1024 + additionalInputTokens;
  const inputRate = Math.max(pricing.inputPerMillion, pricing.cacheWritePerMillion ?? pricing.inputPerMillion, pricing.cacheReadPerMillion ?? pricing.inputPerMillion);
  const rawAmount = (inputTokens * inputRate + maxOutputTokens * pricing.outputPerMillion) * (pricing.multiplier ?? 1) / 1000000;
  const amount = Math.ceil(rawAmount * 100000000) / 100000000;
  if (!validBudgetAmount(amount)) return deny('单次请求预占金额超出安全范围。');
  const snapshot: TokenPricing = Object.fromEntries(PRICING_FIELDS.filter(key => pricing[key] !== undefined).map(key => [key, pricing[key]]));
  return { amount, maxOutputTokens, pricing: snapshot };
}
