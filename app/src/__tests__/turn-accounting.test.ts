import assert from 'node:assert/strict';
import type { AgentRunResult } from '../api/agentTypes';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });
const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
const { accountTurnUsage, getTurnProviderSnapshot } = await import('../api/turnAccounting');
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], balance: 10, budget: 9,
  pricing: { fixture: { inputPerMillion: 1, outputPerMillion: 2, currency: 'CNY' } } });
saveProviderOverride('deepseek', { enabled: true, models: ['fixture'] });
saveModelRoutingConfig({ failoverEnabled: true, providerOrder: ['qwen', 'deepseek'], modelOrder: {} });
assert.equal(getTurnProviderSnapshot('qwen', 'fixture').hasAuthorizedFallback, true);
saveModelRoutingConfig({ failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
assert.equal(getTurnProviderSnapshot('qwen', 'fixture').hasAuthorizedFallback, false);
const result = {
  providerId: 'qwen', model: 'fixture', usageByRoute: [], usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 },
} as unknown as AgentRunResult;
const billed = accountTurnUsage(result);
assert.equal(billed.totalCost, 3);
assert.equal(billed.lowBalances.get('qwen'), 7);
const routes = accountTurnUsage({ ...result, usageByRoute: [
  { providerId: 'qwen', model: 'fixture', phase: 'executor', inputTokens: 1_000_000, outputTokens: 0 },
  { providerId: 'qwen', model: 'fixture', phase: 'architect', inputTokens: 0, outputTokens: 1_000_000 },
] });
assert.equal(routes.totalCost, 3);
assert.equal(routes.lowBalances.get('qwen'), 4, '同站多路只显示最后余额');
const unknown = accountTurnUsage({ ...result, model: 'unpriced', usageByRoute: [] });
assert.equal(unknown.totalCost, 0);
assert.equal(unknown.lowBalances.get('qwen'), 4, '缺失价格仍保留已知余额告警，但不扣费');
const zero = accountTurnUsage({ ...result, providerId: 'deepseek', usage: { inputTokens: 0, outputTokens: 0 } });
assert.equal(zero.totalCost, 0);
console.log('PASS 回合费用核算：授权快照、分路计费、最终余额和缺失价格不伪造成本');
