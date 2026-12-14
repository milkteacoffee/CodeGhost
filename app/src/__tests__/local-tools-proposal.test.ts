import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';

test('制作模型入口复用预算与费用，仅授权目标/一次请求，绝不带工具权限', async () => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    window: { __CODEGHOST_TEST__: true, __TAURI__: { core: {
      invoke: async (command: string) => command === 'get_api_key' ? 'independent-synthetic-fixture-key' : null,
    } } },
  });
  installPersistentKvFixture();
  const { persistentStorage } = await import('../api/persistentKv');
  const config = await import('../api/providerConfig');
  const { USAGE_BUDGET_KEY } = await import('../api/usageBudget');
  const { readUsageLedger } = await import('../api/usageLedger');
  const { initialLocalToolContract } = await import('../api/localToolTypes');
  const { proposeLocalTool, localToolProposalRequest } = await import('../api/localToolProposal');
  config.saveProviderOverride('deepseek', { protocol: 'openai', baseUrl: 'https://fixture.invalid/v1', enabled: true });
  config.saveProviderOverride('qwen', { protocol: 'openai', baseUrl: 'https://other-fixture.invalid/v1', enabled: true });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
  const contract = initialLocalToolContract(['sku']);
  const file = { name: 'a.csv', sha256: 'a', headers: ['sku'], rows: [['0007']], totalRows: 1, shownRows: 1, cellCharacterLimit: 80 };
  const request = localToolProposalRequest({ providerId: 'deepseek', model: 'synthetic-model', contract, notes: '原样追加',
    preview: { inputs: [file], expected: { ...file, name: 'expected.csv' }, notice: 'preview',
      ...{ holdout: { path: 'D:/never-send', content: 'HELDOUT_SECRET' } } } });
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    sent.push({ url: String(input), body: JSON.parse(String(options?.body)) });
    const events = [
      { choices: [{ delta: { content: JSON.stringify(contract) } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } },
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
    await assert.rejects(() => proposeLocalTool(request, new AbortController().signal), /预算已达上限/);
    assert.equal(sent.length, 0);
    persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
    const proposed = await proposeLocalTool(request, new AbortController().signal);
    assert.deepEqual(proposed, contract); assert.equal(sent.length, 1);
    assert(sent[0].url.startsWith('https://fixture.invalid/'));
    assert(!sent[0].body.tools); assert(!JSON.stringify(sent[0]).includes('HELDOUT_SECRET'));
    assert(!JSON.stringify(sent[0]).includes('D:/never-send'));
    const messages = sent[0].body.messages as Array<{ role: string; content: string }>;
    assert.deepEqual(messages, request.messages);
    assert.equal(readUsageLedger().entries.reduce((total, entry) => total + entry.requests, 0), 1);
    globalThis.fetch = async (input, options) => {
      sent.push({ url: String(input), body: JSON.parse(String(options?.body)) });
      return new Response('synthetic upstream failure', { status: 503 });
    };
    await assert.rejects(() => proposeLocalTool(request, new AbortController().signal));
    assert.equal(sent.length, 2, '失败不能自动重试或切换到未授权供应商');
    assert.equal(readUsageLedger().entries.reduce((total, entry) => total + entry.failures, 0), 1);
  } finally { globalThis.fetch = originalFetch; }
});
