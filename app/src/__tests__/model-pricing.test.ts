import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePricingDraft, priceTokenUsage, toPricingDraft } from '../api/modelPricing';
import { readTokenUsage } from '../api/tokenUsage';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });
const prices = { inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 0.2, cacheWritePerMillion: 3, multiplier: 1.5, currency: 'CNY' };
const usage = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 300_000, cacheWriteTokens: 200_000 };
const near = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('缓存从普通输入中排除，四项费用只乘一次倍率，兼容旧价格', () => {
  near(priceTokenUsage(usage, prices).cost, 3.39);
  assert.equal(priceTokenUsage(usage, prices).estimated, false);
  near(priceTokenUsage({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, { inputPerMillion: 2, outputPerMillion: 6 }).cost, 8);
  near(priceTokenUsage(usage, { inputPerMillion: 2, outputPerMillion: 6 }).cost, 2.6);
  assert.equal(priceTokenUsage(usage, { inputPerMillion: 2, outputPerMillion: 6 }).estimated, true);
  assert.equal(priceTokenUsage(usage, { inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 }).cost, 0);
});

test('未知单价不伪装免费，零价格有效，非法倍率与用量拒绝计价', () => {
  for (const pricing of [undefined, {}, { multiplier: 2 }, { ...prices, multiplier: 0 }, { ...prices, multiplier: Infinity }, { ...prices, inputPerMillion: -1 }]) {
    assert.equal(priceTokenUsage(usage, pricing).cost, undefined);
  }
  assert.equal(priceTokenUsage({ ...usage, cacheReadTokens: 2_000_000 }, prices).cost, undefined);
  assert.equal(priceTokenUsage({ ...usage, inputTokens: 1.5 }, prices).cost, undefined);
  assert.equal(priceTokenUsage({ ...usage, estimated: true }, prices).estimated, true);
  assert.equal(priceTokenUsage({ inputTokens: 0, outputTokens: 1 }, { outputPerMillion: 0 }).cost, 0);
});

test('价格草稿保留留空和零，清空移除定价，负数或非数值不能保存', () => {
  assert.deepEqual(parsePricingDraft(toPricingDraft(prices)), prices);
  assert.equal(parsePricingDraft(toPricingDraft()), undefined);
  assert.deepEqual(parsePricingDraft({ ...toPricingDraft(), outputPerMillion: '0' }), { outputPerMillion: 0, currency: 'CNY' });
  for (const text of ['-1', 'Infinity', 'abc']) assert.throws(() => parsePricingDraft({ ...toPricingDraft(), inputPerMillion: text }), /非负有限/);
  for (const text of ['0', '-2', 'Infinity']) assert.throws(() => parsePricingDraft({ ...toPricingDraft(), multiplier: text }), /倍率/);
});

test('OpenAI 与 Responses 缓存属于输入子集，Anthropic 缓存单独加回总输入', () => {
  const empty = { inputTokens: 0, outputTokens: 0 };
  const openai = readTokenUsage('openai', { prompt_tokens: 1_000_000, completion_tokens: 100_000,
    prompt_tokens_details: { cached_tokens: 300_000 }, cache_creation_input_tokens: 200_000 }, empty);
  assert.deepEqual(openai, usage);
  assert.deepEqual(readTokenUsage('openai', { prompt_cache_hit_tokens: 300_000 }, usage), usage);
  assert.equal(readTokenUsage('responses', { input_tokens: 100, input_tokens_details: { cached_tokens: 70 }, output_tokens: 9 }, empty).inputTokens, 100);
  const start = readTokenUsage('anthropic', { input_tokens: 500_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 200_000 }, empty);
  assert.deepEqual(readTokenUsage('anthropic', { output_tokens: 100_000 }, start), usage);
  assert.deepEqual(readTokenUsage('anthropic', { input_tokens: 500_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 200_000, output_tokens: 100_000 }, start), usage);
  assert.throws(() => readTokenUsage('openai', { prompt_tokens_details: { cached_tokens: -1 } }, empty), /INVALID_USAGE/);
});

test('成本台账、任务预算与余额扣减使用同一缓存倍率公式', async () => {
  const config = await import('../api/providerConfig');
  const { appendUsage, parseUsageLedger } = await import('../api/usageLedger');
  const { TaskUsageBudget } = await import('../api/taskUsageBudget');
  const { accountTurnUsage } = await import('../api/turnAccounting');
  config.saveProviderOverride('oneapi', { pricing: { fixture: prices }, balance: 10, budget: 7 });
  const event = { providerId: 'oneapi', model: 'fixture', outcome: 'success' as const, probe: false, durationMs: 1, usage };
  const ledger = appendUsage(parseUsageLedger(null), event, 'development', undefined, prices);
  near(ledger.entries[0].cost, 3.39);
  assert.equal(ledger.entries[0].estimatedRequests, 0);
  const budget = new TaskUsageBudget(5);
  budget.observe(event);
  near(budget.snapshot()?.spent, 3.39);
  const result = accountTurnUsage({ providerId: 'oneapi', model: 'fixture', usage, usageByRoute: [] } as never);
  near(result.totalCost, 3.39);
  near(result.lowBalances.get('oneapi'), 6.61);
  near(config.getProviderOverride('oneapi').balance, 6.61);
  const fallback = appendUsage(parseUsageLedger(null), event, 'development', undefined, { inputPerMillion: 2, outputPerMillion: 6 });
  assert.equal(fallback.entries[0].estimatedRequests, 1);
  const unknown = appendUsage(parseUsageLedger(null), event, 'development', undefined, { multiplier: 2 });
  assert.equal(unknown.entries[0].unpricedRequests, 1);
});
