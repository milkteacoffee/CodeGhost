import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const disk = new Map();
const local = new Map();
const failedKeys = new Set();
const unreadableKeys = new Set();
const logEntries = [];
const base = createPersistentKvFixture(async () => null, disk);
const invoke = async (command, args = {}) => {
  if (command === 'append_execution_logs') { logEntries.push(...args.events); return; }
  if (command === 'persistent_kv_get' && unreadableKeys.has(args.key)) throw new Error('synthetic-private-storage-read');
  if (['persistent_kv_set', 'persistent_kv_compare_exchange'].includes(command) && failedKeys.has(args.key)) {
    throw new Error('synthetic storage write failure');
  }
  return base(command, args);
};
Object.assign(globalThis, {
  localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  window: Object.assign(new EventTarget(), { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } }),
});
const kv = await import('../src/api/persistentKv.ts');
const budget = await import('../src/api/usageBudget.ts');
const ledger = await import('../src/api/usageLedger.ts');
const reservations = await import('../src/api/usageReservations.ts');
const config = await import('../src/api/providerConfig.ts');
const chat = await import('../src/api/chat.ts');
const { executionErrorSummary, initializeExecutionLogging, flushExecutionLogs } = await import('../src/api/executionLog.ts');
const { presentFailure } = await import('../src/api/failurePresentation.ts');
const stopLogging = initializeExecutionLogging();
beforeEach(async () => {
  failedKeys.clear();
  unreadableKeys.clear();
  await kv.retryPersistentKv();
});
after(async () => { await flushExecutionLogs(); stopLogging(); });

test('非财务保存失败不会冒充预算故障，原故障和未保存数据仍保留', async () => {
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{}');
  await kv.flushPersistentKv();
  failedKeys.add('codeghost.web-preview-browser.v1');
  kv.persistentStorage.setItem('codeghost.web-preview-browser.v1', '{"browser":"edge"}');
  await assert.rejects(() => kv.flushPersistentKv(), /未保存/);
  await budget.assertFreshGlobalUsageBudget();
  assert.equal(await reservations.reserveUsageRequest({ providerId: 'openai', model: 'fixture', messages: [], tools: [] }), undefined);
  await reservations.assertUnboundedUsageRequest(undefined, 'fixture');
  const shared = await reservations.readSharedUsageBudget();
  assert.deepEqual(shared.budget, {});
  assert.ok(kv.persistenceIssues().some(issue => issue.key === 'codeghost.web-preview-browser.v1'));
  assert.equal(kv.persistentStorage.getItem('codeghost.web-preview-browser.v1'), '{"browser":"edge"}');
  assert.equal(disk.has('codeghost.web-preview-browser.v1'), false);
  failedKeys.clear();
  await kv.retryPersistentKv();
});

test('预算、账本、共享预约和定价保存失败仍然零请求阻断', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; throw new Error('must not request'); };
  for (const key of [budget.USAGE_BUDGET_KEY, ledger.USAGE_LEDGER_KEY, 'codeghost.usage-reservations.v1', 'codeghost.provider-config.v1']) {
    failedKeys.add(key);
    kv.persistentStorage.setItem(key, kv.persistentStorage.getItem(key) ?? '{}');
    await assert.rejects(() => chat.streamChatDetailed('openai', 'synthetic-model', [{ role: 'user', content: 'fixture' }], () => {}, undefined, [], 'synthetic-only-key'), error => {
      assert.ok(error instanceof budget.UsageBudgetUnavailable);
      assert.match(error.message, /PERSISTENT_KV_UNSAVED/);
      assert.equal(presentFailure(error.message).summary, '预算相关数据尚未保存，本轮已暂停。');
      return true;
    });
    failedKeys.clear();
    await kv.retryPersistentKv();
  }
  assert.equal(requests, 0);
});

test('非财务保存故障下有限预算仍原子预占，零额度仍拒绝', async () => {
  kv.persistentStorage.setItem(ledger.USAGE_LEDGER_KEY, JSON.stringify(ledger.parseUsageLedger(null)));
  kv.persistentStorage.setItem('codeghost.usage-reservations.v1', '{"version":1,"requests":[],"tasks":[],"history":[]}');
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{"daily":1}');
  config.saveProviderOverride('openai', { enabled: true, pricing: { 'synthetic-model': { inputPerMillion: 2, outputPerMillion: 6, currency: 'CNY' } } });
  await kv.flushPersistentKv();
  failedKeys.add('codeghost.sessions');
  kv.persistentStorage.setItem('codeghost.sessions', '{"work":[]}');
  const input = { providerId: 'openai', model: 'synthetic-model', messages: [{ role: 'user', content: 'fixture' }], tools: [], maxOutputTokens: 10 };
  const ticket = await reservations.reserveUsageRequest(input);
  assert.ok(ticket?.requestId);
  await reservations.releaseUnsentUsageRequest(ticket);
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{"daily":0}');
  await assert.rejects(() => reservations.reserveUsageRequest(input), budget.UsageBudgetExceeded);
  failedKeys.clear();
  await kv.retryPersistentKv();
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{}');
  await kv.flushPersistentKv();
});

test('连续41次模型请求中第33次保存故障不误拦后续请求，也不自动重放', async () => {
  config.saveProviderOverride('openai', { baseUrl: 'https://synthetic.invalid/v1', enabled: true, protocol: 'openai' });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['openai'], modelOrder: {} });
  await kv.flushPersistentKv();
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    if (requests === 33) {
      failedKeys.add('codeghost.web-preview-browser.v1');
      kv.persistentStorage.setItem('codeghost.web-preview-browser.v1', '{"browser":"chrome"}');
    }
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'synthetic answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 2 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  for (let round = 0; round < 41; round += 1) {
    const result = await chat.streamChatDetailed('openai', 'synthetic-model', [{ role: 'user', content: 'synthetic project page ' + round }], () => {}, undefined, [], 'synthetic-only-key');
    assert.equal(result.text, 'synthetic answer');
  }
  assert.equal(requests, 41);
  await assert.rejects(() => kv.flushPersistentKv(), /未保存/);
  failedKeys.clear();
  await kv.retryPersistentKv();
});

test('日志能区分预算阻断和本地持久化故障而不写出原文', () => {
  assert.equal(executionErrorSummary(new budget.UsageBudgetUnavailable()).errorCode, 'budget');
  assert.equal(executionErrorSummary(new Error('PERSISTENT_KV_UNSAVED: synthetic private path')).errorCode, 'storage');
});

test('存储读取恢复只清理对应读取故障，日志保留数据类别而非私有异常', async () => {
  unreadableKeys.add(ledger.USAGE_LEDGER_KEY);
  await assert.rejects(() => kv.readPersistentItem(ledger.USAGE_LEDGER_KEY), /synthetic-private-storage-read/);
  assert.ok(kv.persistenceIssues().some(issue => issue.key === ledger.USAGE_LEDGER_KEY));
  unreadableKeys.clear();
  await kv.readPersistentItem(ledger.USAGE_LEDGER_KEY);
  assert.ok(!kv.persistenceIssues().some(issue => issue.key === ledger.USAGE_LEDGER_KEY));
  await flushExecutionLogs();
  assert.ok(logEntries.some(entry => entry.operation === 'storage_ledger' && entry.errorCode === 'storage'));
  assert.ok(logEntries.some(entry => entry.operation === 'storage_sessions' && entry.errorCode === 'storage'));
  assert.ok(!JSON.stringify(logEntries).includes('synthetic-private-storage-read'));
});
