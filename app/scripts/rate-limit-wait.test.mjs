import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';

installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'rate-limit-wait-')), true);
window.__CODEGHOST_TEST__ = true;
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { summarizeContext } = await import('../src/api/contextSummary.ts');
const config = await import('../src/api/providerConfig.ts');
const { persistentStorage } = await import('../src/api/persistentKv.ts');
const ok = () => new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const reset = () => {
  persistentStorage.setItem('codeghost.endpoint-health.v1', '{}');
  config.saveProviderOverride('deepseek', { enabled: true, protocol: 'openai', baseUrl: 'https://rate-wait.invalid/v1', models: ['test'], failureCount: 0, balance: undefined });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['deepseek'], modelOrder: {} });
};
const run = (events, options = {}, signal) => streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }], () => {}, signal, [], 'fixture-key', undefined, undefined,
  { maxAttempts: 2, onRetryWait: event => events.push({ ...event, observedAt: Date.now() }), ...options });

test('真实429短等待先发布倒计时，等待结束才第二次请求，并成对清除', async () => {
  reset(); const events = []; const calls = [];
  globalThis.fetch = async () => { calls.push(Date.now()); return calls.length === 1 ? new Response('rate limited', { status: 429, headers: { 'retry-after': '0.06' } }) : ok(); };
  const result = await run(events);
  assert.equal(result.text, 'OK'); assert.equal(calls.length, 2);
  assert.equal(events.length, 2, '旧版没有将真实等待事实传给界面');
  assert.deepEqual(events.map(e => e.phase), ['waiting', 'finished']);
  assert.equal(events[0].id, events[1].id);
  assert.equal(events[0].providerId, 'deepseek'); assert.equal(events[0].model, 'test');
  assert.equal(events[0].source, 'retry-after');
  assert.equal(events[0].delayMs, 60);
  assert.ok(events[0].retryAt >= events[0].observedAt + 40);
  assert.ok(calls[1] >= events[0].retryAt - 3, '不能在倒计时到点前发出重试');
  assert.ok(events[1].observedAt <= calls[1]);
});

test('等待中取消只发一次请求，并发送finished清除倒计时', async () => {
  reset(); const events = []; let calls = 0; const controller = new AbortController();
  globalThis.fetch = async () => { calls++; return new Response('rate limited', { status: 429, headers: { 'retry-after': '2' } }); };
  await assert.rejects(run(events, { onRetryWait: event => { events.push(event); if (event.phase === 'waiting') controller.abort(); } }, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.deepEqual(events.map(e => e.phase), ['waiting', 'finished']);
});

test('长等待、额度、凭据、探活及耗尽预算均不虚构自动倒计时', async () => {
  for (const item of [
    { status: 429, retry: '11', body: 'rate limited' },
    { status: 429, retry: '0', body: 'insufficient_quota' },
    { status: 401, retry: '0', body: 'unauthorized' },
    { status: 429, retry: '0', body: 'rate limited', options: { maxAttempts: 1 } },
    { status: 429, retry: '0', body: 'rate limited', options: { probe: true } },
  ]) {
    reset(); const events = []; let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(item.body, { status: item.status, headers: { 'retry-after': item.retry } }); };
    await assert.rejects(run(events, item.options), /API_/);
    assert.equal(calls, 1); assert.deepEqual(events, []);
  }
});

test('上游请求数已用满时不承诺自动重试', async () => {
  reset(); config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), advanced: { requestLimit: 1 } });
  const events = []; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }); };
  await assert.rejects(run(events), /API_429/);
  assert.equal(calls, 1); assert.deepEqual(events, []);
});

test('真实Agent工具回灌后限流只重试模型请求，不重复文件工具', async () => {
  reset(); const events = []; let calls = 0; let reads = 0;
  const original = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { if (cmd === 'read_file') { reads++; return { success: true, data: 'unique tool content' }; } return original(cmd, args); };
  globalThis.fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (calls === 1) return new Response('data: '+JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'read-once', type: 'function', function: { name: 'read_file', arguments: '{"path":"source.txt"}' } }] }, finish_reason: 'tool_calls' }] })+'\n\ndata: [DONE]\n\n');
    assert.ok(body.messages.some(m => m.role === 'tool' && m.content.includes('unique tool content')));
    return calls === 2 ? new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }) : ok();
  };
  try {
    await runAgent('Read source.txt', { providerId: 'deepseek', model: 'test', apiKey: 'fixture-key', mode: 'fullauto', maxIterations: 3, allowedTools: ['read_file'], autoVerifyAfterEdits: false, scopedProjectRulesEnabled: false, onRetryWait: event => events.push(event) });
    assert.equal(reads, 1); assert.equal(calls, 3);
    assert.deepEqual(events.map(e => e.phase), ['waiting', 'finished']);
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
});

test('网络退避不显示成厂商限流', async () => {
  reset(); const events = []; let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? new Response('gateway failed', { status: 503, headers: { 'retry-after': '0' } }) : ok();
  await run(events); assert.equal(calls, 2); assert.deepEqual(events, []);
});

test('倒计时观察异常不改变既有请求预算或请求结果', async () => {
  reset(); let calls = 0; let observed = 0;
  globalThis.fetch = async () => ++calls === 1 ? new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }) : ok();
  assert.equal((await run([], { onRetryWait: () => { observed++; throw new Error('UI observer failed'); } })).text, 'OK');
  assert.equal(calls, 2); assert.equal(observed, 2);
});

test('整次时限短于服务端等待时不显示不能兑现的重试倒计时', async () => {
  reset(); config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), advanced: { totalDeadlineMs: 30000, accountThrottleSeconds: 120 } });
  const events = []; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } }); };
  await assert.rejects(run(events), /^Error: FAILOVER_DEADLINE/);
  assert.equal(calls, 1); assert.deepEqual(events, []);
});

const summaryWindow = () => { const summary = { role: 'user', content: 's'.repeat(2000) }; return { summary, messages: [summary, { role: 'user', content: 'latest' }], dropped: [{ role: 'user', content: 'old conversation' }] }; };
test('实际摘要请求透传等待事件，摘要自身短期限不虚构自动重试', async () => {
  for (const timeoutMs of [20000, 40]) {
    reset(); config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), cheapModel: { providerId: 'deepseek', model: 'test' } });
    const events = []; let calls = 0;
    globalThis.fetch = async () => ++calls === 1 ? new Response('rate limited', { status: 429, headers: { 'retry-after': timeoutMs === 40 ? '1' : '0' } }) : ok();
    await summarizeContext(summaryWindow(), { providerId: 'deepseek', model: 'test', apiKey: 'fixture-key', timeoutMs, onUsage: () => {}, onRetryWait: event => events.push(event) });
    assert.equal(calls, timeoutMs === 40 ? 1 : 2);
    assert.deepEqual(events.map(e => e.phase), timeoutMs === 40 ? [] : ['waiting', 'finished']);
  }
});

test('没有服务端秒数时展示实际退避，不能声称厂商要求固定30秒', async () => {
  reset(); const events = []; let calls = 0;
  const random = Math.random; Math.random = () => 0;
  try {
    globalThis.fetch = async () => ++calls === 1 ? new Response('rate limited', { status: 429 }) : ok();
    await run(events);
    assert.equal(calls, 2); assert.equal(events.length, 2);
    assert.equal(events[0].source, 'backoff'); assert.equal(events[0].delayMs, 500);
  } finally { Math.random = random; }
});
