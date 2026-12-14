import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';

const temporary = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-deadline-'));
installGlobals(temporary, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
const invoke = createPersistentKvFixture(async (command, args) => command === 'get_api_key' ? 'deadline-fixture-key' : originalInvoke(command, args));
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { failoverTuning } = await import('../src/api/failoverTuning.ts');
const { flushPersistentKv } = await import('../src/api/persistentKv.ts');
const { listFailoverTraces } = await import('../src/api/providerFailover.ts');
const off = { profile: 'off', autoByProvider: true, glossaryOverrides: {}, stacks: [] };
const tools = [{ name: 'write_file', description: 'Write a fixture file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } }];
const frame = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`;
const settle = () => new Promise(resolve => setImmediate(resolve));
let requests;
let controller;
let requestSignal;
let ready;

async function start(protocol = 'openai', advanced = {}, signal) {
  config.saveProviderOverride('qwen', { enabled: true, protocol, baseUrl: 'https://deadline-fixture.invalid/v1', models: ['slow-model'] });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen'], modelOrder: {}, advanced });
  config.resetProviderFailure('qwen');
  await flushPersistentKv();
  requests = 0;
  const opened = new Promise(resolve => { ready = resolve; });
  globalThis.fetch = async (_url, init) => {
    requests += 1;
    requestSignal = init.signal;
    return new Response(new ReadableStream({ start(value) { controller = value; ready(); } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const operation = streamChatDetailed('qwen', 'slow-model', [{ role: 'user', content: '编写并验证排序算法' }], () => {}, signal, tools, 'deadline-fixture-key', undefined, 'high', { localeEnhancement: off });
  const outcome = operation.then(result => ({ result }), error => ({ error }));
  await opened;
  await settle();
  return { outcome };
}

async function emit(value, elapsed = 60_000) {
  mock.timers.tick(elapsed);
  controller.enqueue(new TextEncoder().encode(frame(value)));
  await settle();
}

const protocols = {
  openai: {
    thinking: { choices: [{ delta: { reasoning_content: '持续思考' } }] },
    first: { choices: [{ delta: { tool_calls: [{ index: 0, id: 'write-slow', type: 'function', function: { name: 'write_file', arguments: '{"path":"sort.js",' } }] } }] },
    last: { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"export const sort = x => [...x].sort((left, right) => left - right);"}' } }] } }] },
    finish: '[DONE]',
  },
  anthropic: {
    thinking: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '持续思考' } },
    first: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'write-slow', name: 'write_file', input: {} } },
    last: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"sort.js","content":"export const sort = x => [...x].sort((left, right) => left - right);"}' } },
    finish: { type: 'message_stop' },
  },
  responses: {
    thinking: { type: 'response.reasoning_summary_text.delta', delta: '持续思考' },
    first: { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'write-slow', call_id: 'write-slow', name: 'write_file' } },
    last: { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"path":"sort.js","content":"export const sort = x => [...x].sort((left, right) => left - right);"}' },
    finish: { type: 'response.completed', response: { status: 'completed' } },
  },
};

for (const [protocol, events] of Object.entries(protocols)) {
  test(`${protocol} 持续思考及工具片段跨过三分钟仍可完成，且不重发`, async () => {
    const { outcome: pending } = await start(protocol);
    await emit(events.thinking);
    await emit(events.thinking);
    await emit(events.first);
    await emit(events.last);
    await emit(events.finish, 0);
    const outcome = await pending;
    assert.ifError(outcome.error);
    assert.equal(outcome.result.toolCalls.length, 1);
    assert.equal(outcome.result.toolCalls[0].name, 'write_file');
    assert.equal(outcome.result.toolCalls[0].arguments.path, 'sort.js');
    assert.equal(requests, 1);
    mock.timers.reset();
  });
}

test('显式三十秒时限仍优先于慢流，不计为厂商故障或重发', async () => {
  const { outcome: pending } = await start('openai', { totalDeadlineMs: 30_000 });
  await emit(protocols.openai.thinking, 10_000);
  mock.timers.tick(20_000);
  const outcome = await pending;
  assert.match(String(outcome.error), /FAILOVER_DEADLINE/);
  assert.equal(requestSignal.aborted, true);
  assert.equal(requests, 1);
  assert.equal(config.getProviderHealth('qwen').consecutiveFailures, 0);
  assert.equal(listFailoverTraces()[0].attempts[0].skipReason, 'deadline');
  mock.timers.reset();
});

test('持续流仍受十分钟硬上限约束', async () => {
  const { outcome: pending } = await start();
  assert.equal(failoverTuning().totalDeadlineMs, 600_000);
  for (let index = 0; index < 9; index += 1) await emit(protocols.openai.thinking);
  mock.timers.tick(60_000);
  const outcome = await pending;
  assert.match(String(outcome.error), /FAILOVER_DEADLINE/);
  assert.equal(requests, 1);
  mock.timers.reset();
});

test('已有工具片段后九十秒无数据应停止，不能因延长整体时限自动重发', async () => {
  const { outcome: pending } = await start();
  await emit(protocols.openai.first, 0);
  mock.timers.tick(90_000);
  const outcome = await pending;
  assert.match(String(outcome.error), /STREAM_IDLE_TIMEOUT/);
  assert.equal(requests, 1);
  mock.timers.reset();
});

test('用户停止保留原始原因，慢思考不妨碍取消', async () => {
  const abort = new AbortController();
  const { outcome: pending } = await start('openai', {}, abort.signal);
  await emit(protocols.openai.thinking);
  const reason = new DOMException('用户停止', 'AbortError');
  abort.abort(reason);
  const outcome = await pending;
  assert.equal(outcome.error, reason);
  assert.equal(requestSignal.aborted, true);
  assert.equal(requests, 1);
  mock.timers.reset();
});


test('真实Agent慢思考跨过三分钟后只写一次文件并执行真实断言闭环', { skip: !process.env.CODEGHOST_NATIVE_EXE && '需要显式批准的原生测试宿主以生成真实工作区变化观察，禁止模拟通过' }, async () => {
  const { runAgent } = await import('../src/api/agent.ts');
  const { getAgentSettings, saveAgentSettings } = await import('../src/api/agentSettings.ts');
  saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
  config.saveProviderOverride('qwen', { enabled: true, protocol: 'openai', baseUrl: 'https://deadline-agent-fixture.invalid/v1', models: ['qwen-plus'] });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {}, advanced: {} });
  config.resetProviderFailure('qwen');
  fs.writeFileSync(path.join(temporary, 'sort.test.mjs'),
    "import assert from 'node:assert/strict';\nimport { sort } from './sort.mjs';\n" +
    "assert.deepEqual(sort([3, 1, 2]), [1, 2, 3]);\nassert.deepEqual(sort([-1, 4, 0]), [-1, 0, 4]);\nconsole.log('2 actual sorting assertions passed');\n");
  await flushPersistentKv();
  let requests = 0;
  let writes = 0;
  let checks = 0;
  let waitedBeforeWrite = 0;
  let verified = false;
  let commandResult;
  const toolResults = [];
  const observedInvoke = async (command, args) => {
    if (command === 'write_file') writes += 1;
    if (command === 'exec_command') checks += 1;
    const result = await invoke(command, args);
    if (command === 'exec_command') commandResult = result;
    return result;
  };
  window.__TAURI_INTERNALS__.invoke = observedInvoke;
  window.__TAURI__.core.invoke = observedInvoke;
  let opened;
  const ready = new Promise(resolve => { opened = resolve; });
  globalThis.fetch = async (_url, init) => {
    requests += 1;
    if (requests === 1) return new Response(new ReadableStream({ start(value) { controller = value; opened(); } }),
      { headers: { 'content-type': 'text/event-stream' } });
    const body = JSON.parse(init.body);
    assert.ok(body.messages.some(message => message.role === 'tool' && String(message.content).includes('sort.mjs')));
    let delta;
    if (requests === 2) delta = { tool_calls: [{ index: 0, id: 'verify-sort', type: 'function', function: { name: 'exec_command',
      arguments: JSON.stringify({ cmd: process.execPath, args: ['sort.test.mjs'], verification: true, timeout_secs: 10 }) } }] };
    else {
      verified = body.messages.some(message => message.role === 'tool' && String(message.content).includes('2 actual sorting assertions passed'));
      delta = { content: '排序已编写，并通过两项真实断言。' };
    }
    return new Response(frame({ choices: [{ delta, finish_reason: requests === 2 ? 'tool_calls' : 'stop' }] }) + frame('[DONE]'),
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const startedAt = Date.now();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: startedAt });
  try {
    const pending = runAgent('编写 sort.mjs 并运行 sort.test.mjs 验证排序', {
      providerId: 'qwen', model: 'qwen-plus', apiKey: 'deadline-agent-fixture-key', workspacePath: temporary,
      mode: 'fullauto', maxIterations: 4, autoVerifyAfterEdits: true, scopedProjectRulesEnabled: false,
      allowedTools: ['write_file', 'exec_command', 'discover_project_checks'],
      onToolCall: (call, result) => toolResults.push({ name: call.name, result }),
      onToolStart: call => { if (call.name === 'write_file') { waitedBeforeWrite = Date.now() - startedAt; mock.timers.reset(); } },
    });
    const outcome = pending.then(result => ({ result }), error => ({ error }));
    await ready;
    await settle();
    await emit(protocols.openai.thinking);
    await emit(protocols.openai.thinking);
    await emit({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'write-sort', type: 'function', function: { name: 'write_file', arguments: '{"path":"sort.mjs",' } }] } }] });
    await emit({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"export const sort = values => [...values].sort((left, right) => left - right);\\n"}' } }] } }] });
    await emit('[DONE]', 0);
    const finished = await outcome;
    assert.ifError(finished.error);
    assert.ok(waitedBeforeWrite >= 240_000);
    assert.equal(writes, 1);
    assert.equal(checks, 1, JSON.stringify(toolResults));
    assert.equal(requests, 3, JSON.stringify({ commandResult, toolResults }));
    assert.equal(verified, true, JSON.stringify(commandResult));
    assert.equal(finished.result.verification.status, 'passed', JSON.stringify({ verification: finished.result.verification, commandResult, toolResults }));
    assert.match(fs.readFileSync(path.join(temporary, 'sort.mjs'), 'utf8'), /export const sort/);
  } finally {
    mock.timers.reset();
    window.__TAURI_INTERNALS__.invoke = invoke;
    window.__TAURI__.core.invoke = invoke;
  }
});

test.afterEach(() => { mock.timers.reset(); controller = undefined; });
test.after(async () => { await flushPersistentKv(); fs.rmSync(temporary, { recursive: true, force: true }); });
