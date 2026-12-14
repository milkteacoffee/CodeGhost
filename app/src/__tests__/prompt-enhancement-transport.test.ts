import assert from 'node:assert/strict';
import test from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';

test('实际增强请求复用预算、独立模型和费用归集，失败不跨站且不执行工具', async () => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: async (command: string) =>
      command === 'get_api_key' ? 'independent-fixture' : command === 'list_configured_providers' ? [{ id: 'deepseek', has_key: true }] : null } } } });
  installPersistentKvFixture();
  const { persistentStorage, flushPersistentKv } = await import('../api/persistentKv');
  const config = await import('../api/providerConfig');
  const { savePromptEnhancementSettings, readPromptEnhancementSettings, assertEnhancementModelAvailable } = await import('../api/promptEnhancementSettings');
  const { requestPromptEnhancement } = await import('../api/promptEnhancementRequest');
  const { readUsageLedger } = await import('../api/usageLedger');
  const { USAGE_BUDGET_KEY } = await import('../api/usageBudget');
  config.saveProviderOverride('deepseek', { protocol: 'openai', baseUrl: 'https://enhance-fixture.invalid/v1', enabled: true, models: ['enhancer', 'image-model'],
    modelCapabilities: { 'image-model': { outputTypes: ['image'] } } });
  config.saveProviderOverride('qwen', { protocol: 'openai', baseUrl: 'https://other-fixture.invalid/v1', enabled: true });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'qwen', model: 'main-model' })); await flushPersistentKv();
  const before = await readPromptEnhancementSettings();
  await savePromptEnhancementSettings({ template: '{{prompt}}', model: { providerId: 'deepseek', model: 'enhancer' } }, before);
  await assert.rejects(assertEnhancementModelAvailable({ providerId: 'deepseek', model: 'missing' }), /增强模型已/);
  await assert.rejects(assertEnhancementModelAvailable({ providerId: 'deepseek', model: 'image-model' }), /文本输出/);
  const sent: Array<{url: string; body: Record<string, unknown>}> = []; let fail = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push({ url: String(url), body: JSON.parse(String(options?.body)) });
    if (fail) return new Response('synthetic unavailable', { status: 503 });
    return new Response('data: '+JSON.stringify({ choices: [{ delta: { content: '请完成目标并验证结果。' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 } })+'\n\ndata: [DONE]\n\n');
  };
  try {
    assert.equal((await requestPromptEnhancement({ prompt: '整理这个目标' })).text, '请完成目标并验证结果。');
    assert.equal(sent.length, 1); assert(sent[0].url.startsWith('https://enhance-fixture.invalid/'));
    assert.equal(sent[0].body.model, 'enhancer'); assert.equal(sent[0].body.tools, undefined);
    assert(!JSON.stringify(sent[0].body).includes('main-model'));
    const entries = readUsageLedger().entries.filter(row => row.purpose === 'enhancement');
    assert.equal(entries.reduce((sum, row) => sum + row.requests, 0), 1);
    assert.equal(entries[0].inputTokens, 100); assert.equal(entries[0].outputTokens, 20);
    assert.equal(JSON.parse(persistentStorage.getItem('codeghost.prefs.v1')!).model, 'main-model');
    fail = true; const count = sent.length;
    await assert.rejects(requestPromptEnhancement({ prompt: '失败测试' }), /503|unavailable/i); assert.equal(sent.length - count, 1);
    config.saveProviderOverride('deepseek', { enabled: false });
    await assert.rejects(assertEnhancementModelAvailable({ providerId: 'deepseek', model: 'enhancer' }), /增强模型已/);
    config.saveProviderOverride('deepseek', { enabled: true });
    persistentStorage.setItem(USAGE_BUDGET_KEY, JSON.stringify({ daily: 0 }));
    await flushPersistentKv();
    const budgetCount = sent.length;
    await assert.rejects(requestPromptEnhancement({ prompt: '不应绕过预算' }), /预算|BUDGET/);
    assert.equal(sent.length, budgetCount);
  } finally { globalThis.fetch = originalFetch; }
});
