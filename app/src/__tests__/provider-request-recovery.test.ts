import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { providerRequestIssue } from '../api/providerRequestError';

const storage = new Map<string, string>();
const calls: Array<{ command: string; args: any }> = [];
let transport: (command: string, args: any) => Promise<unknown> = async () => null;
const invoke = createPersistentKvFixture(async (command, args) => {
  calls.push({ command, args });
  return transport(command, args);
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Windows NT 10.0' } });
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => storage.delete(key) },
  window: { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, dispatchEvent: () => true,
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args), clearTimeout: (timer: any) => clearTimeout(timer) } });
const { providerFetch, streamChatDetailed, formatProviderFailureMessage } = await import('../api/chat');
const { saveProviderOverride, saveModelRoutingConfig, getModelRoutingConfig } = await import('../api/providerConfig');
const { executionErrorSummary } = await import('../api/executionLog');
const { presentFailure } = await import('../api/failurePresentation');

test('Windows长历史预处理不再在12秒切断，更不隐式叠加curl重发', async context => {
  calls.length = 0;
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let rejectSend: (error: Error) => void = () => undefined;
  let sent = false;
  transport = async command => {
    if (command === 'plugin:http|fetch') return 1;
    if (command === 'plugin:http|fetch_send') { sent = true; return new Promise((_resolve, reject) => { rejectSend = reject; }); }
    if (command === 'plugin:http|fetch_cancel') { rejectSend(new Error('Request cancelled')); return; }
    throw new Error(`Unexpected transport ${command}`);
  };
  const pending = providerFetch('https://fixture.invalid/v1/chat/completions', { method: 'POST', body: '{}' });
  let failed = false;
  void pending.catch(() => { failed = true; });
  try {
    for (let attempt = 0; attempt < 20 && !sent; attempt++) await setImmediate();
    assert.ok(sent);
    assert.equal(calls.find(call => call.command === 'plugin:http|fetch')!.args.clientConfig.connectTimeout, 12000);
    context.mock.timers.tick(24001);
    await setImmediate();
    assert.equal(failed, false, '原日志中24秒内的两次切断已经消除');
    context.mock.timers.tick(155999);
    await assert.rejects(pending, /等待供应商响应头超过 180 秒/);
    assert.equal(calls.filter(call => /curl_provider/.test(call.command)).length, 0, '响应头等待到期不暗中增加一次重发');
  } finally { context.mock.timers.reset(); }
});

test('HTTP400保留诊断但不盲目重试、不改写历史或推理预算', async () => {
  (window as any).__CODEGHOST_TEST__ = true;
  const originalFetch = globalThis.fetch;
  saveProviderOverride('oneapi', { nativeOutput: false, enabled: true, baseUrl: 'https://fixture.invalid/v1', models: ['deepseek-v4.1-flash'],
    protocol: 'openai', balance: 100 });
  saveModelRoutingConfig({ ...getModelRoutingConfig(), failoverEnabled: false,
    advanced: { attemptsPerProvider: 5 } });
  const cases = [
    ['maximum context length exceeded', 'request_context'],
    ['max_tokens must be between 1 and 32768', 'request_output'],
    ['Missing reasoning_content in assistant tool call', 'request_reasoning'],
    ['tool_call_id must follow tool_calls', 'request_tools'],
    ['Unknown parameter stream_options', 'request_parameter'],
    ['Invalid message content', 'request_content'],
    ['Invalid request', 'request'],
  ] as const;
  const messages = [{ role: 'user' as const, content: '保留已有项目记忆' }];
  const before = structuredClone(messages);
  try {
    for (const [message, expected] of cases) {
      let requests = 0;
      globalThis.fetch = async (_url, init) => {
        requests++; const body = JSON.parse(String(init?.body));
        assert.equal(body.reasoning_effort, 'max'); assert.equal(body.max_tokens, 65536);
        return new Response(JSON.stringify({ error: message }), { status: 400 });
      };
      let failure: unknown;
      try { await streamChatDetailed('oneapi', 'deepseek-v4.1-flash', messages, () => undefined, undefined, [], 'fixture-key',
        undefined, '最高', { singleProvider: true, maxAttempts: 5 }); } catch (error) { failure = error; }
      assert.ok(failure instanceof Error); assert.equal(requests, 1);
      assert.equal(executionErrorSummary(failure).errorCode, expected);
      assert.equal(providerRequestIssue(failure.message), expected === 'request' ? undefined : expected);
      const detail = formatProviderFailureMessage(failure, '测试中转');
      assert.ok(detail.includes(message)); assert.match(detail, /HTTP 400/);
      assert.notEqual(presentFailure(detail).summary, '厂商没有完成这次请求。');
      assert.deepEqual(messages, before);
    }
  } finally { globalThis.fetch = originalFetch; }
});
