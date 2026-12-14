import assert from 'node:assert/strict';
import { test } from 'node:test';
import { headlessFailureMessage } from '../src/api/headlessFailure.ts';
import { markExecutionFailure } from '../src/api/executionFailure.ts';

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  clear: () => storage.clear() };
globalThis.window = { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
  __TAURI_INTERNALS__: { invoke: async () => null } };
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
const { executeHeadless, formatHeadlessOutput } = await import('../src/api/headless.ts');

test('供应商失败只保留有限HTTP状态与安全说明，不输出任意上游正文', () => {
  for (const text of ['API_401: fixture-upstream-sensitive', 'API_429: fixture-upstream-sensitive',
    'TRANSPORT_NETWORK: fixture-upstream-sensitive', 'fixture-upstream-sensitive']) {
    const message = headlessFailureMessage(text, 4);
    assert.ok(!message.includes('fixture-upstream-sensitive'));
    assert.ok(message.includes('正文已省略'));
  }
  assert.match(headlessFailureMessage('API_401: private', 4), /^API_401/);
  assert.equal(headlessFailureMessage('停止未确认', 6), '停止未确认');
  assert.equal(headlessFailureMessage('用户取消', 5), '用户取消');
});

test('JSON、流式、文本、错误事件及共享会话均不持久化上游正文，退出码仍为4', async () => {
  const events = [];
  const sessions = [];
  const upstream = 'fixture-upstream-sensitive Authorization: Bearer fixture-private-key';
  const result = await executeHeadless({ prompt: '只读解释代码', workspace: 'D:/isolated-cli-fixture',
    outputFormat: 'json', allowWrite: false }, { sanitizeProviderErrors: true, onEvent: event => events.push(event),
    persistSession: session => sessions.push(session),
    run: async () => { throw markExecutionFailure(new Error('API_401: ' + upstream), 'provider'); } });
  assert.equal(result.exitCode, 4);
  assert.equal(result.success, false);
  assert.equal(result.payload.exitCode, 4);
  const serialized = JSON.stringify({ result, events, sessions });
  assert.ok(!serialized.includes('fixture-upstream-sensitive') && !serialized.includes('fixture-private-key'));
  for (const format of ['json', 'text', 'stream-json']) {
    assert.ok(!formatHeadlessOutput(format, result).includes('fixture-upstream-sensitive'));
  }
  assert.ok(sessions.length > 0 && events.some(event => event.type === 'error' && event.exitCode === 4));
});

test('共享编排默认保留内部结构化失败信息，CLI安全投影为显式边界', async () => {
  const message = 'API_401: fixture-internal-provider-error';
  const result = await executeHeadless({ prompt: '只读解释代码', workspace: 'D:/isolated-cli-fixture',
    outputFormat: 'json', allowWrite: false }, {
    run: async () => { throw markExecutionFailure(new Error(message), 'provider'); } });
  assert.equal(result.exitCode, 4);
  assert.ok(result.text.includes(message));
});

test('传输固定分类经过真实headless失败出口与共享会话仍保留，底层正文始终省略', async () => {
  for (const code of ['TRANSPORT_TLS', 'TRANSPORT_PROXY', 'TRANSPORT_TIMEOUT', 'TRANSPORT_NETWORK']) {
    const sessions = [];
    const result = await executeHeadless({ prompt: '只读解释代码', workspace: 'D:/isolated-cli-fixture',
      outputFormat: 'json', allowWrite: false }, { sanitizeProviderErrors: true,
      persistSession: session => sessions.push(session),
      run: async () => { throw markExecutionFailure(new Error(code + ': fixture-private-detail'), 'provider'); } });
    assert.equal(result.exitCode, 4);
    assert.ok(result.payload.error.startsWith(code + '：'), JSON.stringify(result.payload));
    assert.ok(!JSON.stringify({ result, sessions }).includes('fixture-private-detail'));
  }
});
