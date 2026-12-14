import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const disk = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: createPersistentKvFixture(async (command: string) => command === 'get_api_key' ? 'fixture-key' : null, disk) } },
} });
const requests: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (_url, init) => {
  requests.push(String(init?.body));
  return new Response('data: {"choices":[{"delta":{"content":"合成回复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { readUsageLedger, parseUsageLedger, USAGE_LEDGER_KEY } = await import('../api/usageLedger');
const { flushPersistentKv, persistenceIssues } = await import('../api/persistentKv');
const { restrictSubAgentOptions } = await import('../api/subAgentDispatch');
const { testProviderConnection } = await import('../api/chat');
const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
saveProviderOverride('qwen', { enabled: true, models: ['fixture'] });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
const options = {
  onContextUsage: (usage: import('../api/contextUsage').ContextUsage) => { assert.ok(usage.estimatedTotal > 0); contextSnapshots.push(usage); },
  providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', maxIterations: 1, maxContextTokens: 8_000,
  allowedTools: ['read_file'],
  sessionMemory: { text: 'MEMORY_ANCHOR 不得丢失的早期目标', turnAt: 201, updatedAt: '' },
  workingState: { role: 'user' as const, content: '<working_state>WORKING_ANCHOR 验证仍失败</working_state>' },
  history: Array.from({ length: 80 }, (_, index) => ({
    role: index % 2 ? 'assistant' as const : 'user' as const, content: `第${index}条合成历史`.repeat(200),
  })),
};
const contextSnapshots: import('../api/contextUsage').ContextUsage[] = [];
try {
  for (const mode of ['fullauto', 'autoedit', 'plan'] as const) {
    requests.length = 0;
    contextSnapshots.length = 0;
    const completed = await runAgent('CURRENT_ANCHOR 继续', { ...options, mode, sessionId: `ledger-${mode}` });
    assert.match(JSON.stringify(completed.contextMessages), /合成回复/, `${mode} 会话落盘包含本轮模型上下文`);
    assert.ok(contextSnapshots.length >= 2, `${mode} 请求前和完成后都有真实分类`);
    assert.ok(contextSnapshots.at(-1)!.categories.systemPrompt > 0);
    assert.ok(contextSnapshots.at(-1)!.categories.systemTools > 0);
    assert.ok(requests.length > 0);
    const entries = readUsageLedger().entries.filter(entry => entry.sessionIds[0] === `ledger-${mode}`);
    assert.equal(entries.reduce((sum, entry) => sum + entry.requests, 0), requests.length, '业务请求与台账逐次对账');
    assert.ok(entries.every(entry => entry.purpose === (mode === 'plan' ? 'planning' : 'development')));
    assert.ok(entries.every(entry => entry.estimatedRequests === entry.requests), '缺少供应商用量时明确估算');
    for (const body of requests) {
      assert.match(body, /MEMORY_ANCHOR/, `${mode} 原始模型请求必须含累积记忆`);
      assert.match(body, /WORKING_ANCHOR/, `${mode} 裁剪不能丢工作进度`);
      assert.match(body, /CURRENT_ANCHOR/);
    }
  }
  saveModelRoutingConfig({ strategy: 'architect-executor', failoverEnabled: false,
    providerOrder: ['qwen'], modelOrder: {}, architect: { providerId: 'qwen', model: 'fixture' },
    executor: { providerId: 'qwen', model: 'fixture' } });
  requests.length = 0;
  await runAgent('CURRENT_ANCHOR 继续', { ...options, mode: 'fullauto', sessionId: 'ledger-architecture' });
  assert.equal(requests.length, 2);
  const architectureEntries = readUsageLedger().entries.filter(entry => entry.sessionIds[0] === 'ledger-architecture');
  assert.equal(architectureEntries.find(entry => entry.purpose === 'planning')?.requests, 1);
  assert.equal(architectureEntries.find(entry => entry.purpose === 'development')?.requests, 1);
  for (const body of requests) {
    assert.match(body, /MEMORY_ANCHOR/);
    assert.match(body, /WORKING_ANCHOR/);
  }
  const child = restrictSubAgentOptions({ ...options, usagePurpose: 'planning', sessionId: 'ledger-child' });
  assert.equal(child.usagePurpose, 'subagent', '子任务不可继承父任务的规划用途');
  requests.length = 0;
  await runAgent('只读分析', child);
  const childEntries = readUsageLedger().entries.filter(entry => entry.sessionIds[0] === 'ledger-child');
  assert.equal(childEntries.reduce((sum, entry) => sum + entry.requests, 0), requests.length);
  assert.ok(childEntries.length > 0 && childEntries.every(entry => entry.purpose === 'subagent'));
  requests.length = 0;
  await runAgent('只读审查', { ...child, usagePurpose: 'review', sessionId: 'ledger-review' });
  const reviewEntries = readUsageLedger().entries.filter(entry => entry.sessionIds[0] === 'ledger-review');
  assert.ok(reviewEntries.length > 0 && reviewEntries.every(entry => entry.purpose === 'review'));
  assert.equal(reviewEntries.reduce((sum, entry) => sum + entry.requests, 0), requests.length);
  const beforeProbe = readUsageLedger().entries.filter(entry => entry.purpose === 'probe').reduce((sum, entry) => sum + entry.requests, 0);
  requests.length = 0;
  const probe = await testProviderConnection('qwen', 'fixture');
  assert.equal(probe.usage.estimated, true);
  assert.ok(probe.usage.inputTokens > 0 && probe.usage.outputTokens > 0);
  assert.equal(requests.length, 1);
  const afterProbe = readUsageLedger().entries.filter(entry => entry.purpose === 'probe').reduce((sum, entry) => sum + entry.requests, 0);
  assert.equal(afterProbe - beforeProbe, 1, '独立连接测试默认记一次探活');
  assert.ok(readUsageLedger().entries.filter(entry => entry.purpose === 'probe')
    .every(entry => entry.estimatedRequests === entry.requests), '探活估算标记进入台账');
  await flushPersistentKv();
  assert.deepEqual(persistenceIssues(), []);
  assert.deepEqual(parseUsageLedger(disk.get(USAGE_LEDGER_KEY)!), readUsageLedger(), '模拟原生 KV 保存所有用途与会话');
} finally {
  globalThis.fetch = originalFetch;
}
console.log('PASS 实际Agent请求：全自动/自动编辑/计划/架构执行均保留记忆与工作进度，窗口裁剪不可丢失');
