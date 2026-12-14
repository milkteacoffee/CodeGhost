import assert from 'node:assert/strict';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
const nativeCalls = [];
const invoke = createPersistentKvFixture(async command => {
  nativeCalls.push(command);
  if (command === 'get_api_key') return 'offline-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'exec_command') return { success: true, stdout: '', stderr: '', exit_code: 0 };
  return { success: true, data: 'fixture' };
}, storage);
globalThis.window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
const { consumeSse, streamChatDetailed, formatProviderFailureMessage } = await import('../src/api/chat.ts');
const { AGENT_TOOL_DEFINITIONS } = await import('../src/api/toolSchemas.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { workspaceAdmission } = await import('../src/api/workspaceAdmission.ts');
const config = await import('../src/api/providerConfig.ts');
const { persistentStorage } = await import('../src/api/persistentKv.ts');
const frame = payload => `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const sse = payloads => new Response(payloads.map(frame).join(''), { headers: { 'content-type': 'text/event-stream' } });
const text = content => ({ choices: [{ delta: { content } }] });
const call = (index, name, json) => ({ index, id: `call_${index}`, function: { name, arguments: json } });
const tools = parts => ({ choices: [{ delta: { tool_calls: parts } }] });
const chat = (provider = 'deepseek', signal, delta = () => {}) => streamChatDetailed(
  provider, 'fixture-model', [{ role: 'user', content: '仅在完整响应后执行工具' }], delta,
  signal, AGENT_TOOL_DEFINITIONS, 'offline-key',
);
const checks = [];
async function test(name, execute) {
  storage.clear();
  for (const key of ['codeghost.provider-config.v1', 'codeghost.model-routing.v1', 'codeghost.endpoint-health.v1']) persistentStorage.removeItem(key);
  nativeCalls.length = 0;
  try { await execute(); checks.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { checks.push({ name, passed: false }); console.error(`FAIL ${name}: ${error.message}`); }
}

await test('HTTP200中的错误事件必须报错，不得返回空成功或自动重试', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests++; return sse([{ error: { type: 'invalid_request_error', message: 'input is invalid' } }]); };
  await assert.rejects(chat(), /STREAM_PROVIDER_ERROR/);
  assert.equal(requests, 1);
});
await test('Anthropic正文后错误保留已显示内容，不重放到其他模型', async () => {
  let requests = 0; let visible = '';
  config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: ['anthropic', 'deepseek'], modelOrder: {}, strategy: 'standard' });
  globalThis.fetch = async () => {
    requests++;
    return sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: '尚在处理' } }, { type: 'error', error: { type: 'overloaded_error', message: 'overloaded' } }]);
  };
  await assert.rejects(chat('anthropic', undefined, value => { visible = value; }), /STREAM_PROVIDER_ERROR/);
  assert.equal(visible, '尚在处理'); assert.equal(requests, 1);
});
await test('事件回调异常不能被当作JSON心跳吞掉', async () => {
  const expected = new Error('observer failed');
  await assert.rejects(consumeSse(sse([text('x'), '[DONE]']), () => { throw expected; }), error => error === expected);
});
await test('坏JSON事件不能被跳过再执行后续工具', async () => {
  globalThis.fetch = async () => new Response('data: {broken}\n\n' + frame(tools([call(0, 'write_file', '{"path":"x","content":"x"}')])) + frame('[DONE]'));
  await assert.rejects(chat(), /STREAM_INVALID_EVENT/);
});
await test('不完整JSON参数导致整批拒绝，不执行其中有效的写入', async () => {
  let requests = 0;
  storage.set('codeghost.agent-settings.v1', JSON.stringify({ hooksEnabled: true, hooks: ['task_complete', 'task_error'].map(event => ({ id: event, name: event, event, command: 'test-hook', timeoutSeconds: 1, failurePolicy: 'continue', enabled: true })) }));
  const events = [];
  globalThis.fetch = async () => {
    requests++;
    return sse([tools([call(0, 'write_file', '{"path":"ok.txt","content":"do not write"}'), call(1, 'write_file', '{"path":')]), '[DONE]']);
  };
  const corrections = [];
  await assert.rejects(runAgent('完成两个文件', { providerId: 'deepseek', model: 'fixture-model', apiKey: 'offline-key', workspacePath: 'D:/fixture',
    onToolFormatRecovery: event => corrections.push(event.attempt), onHook: event => events.push(event.event) }),
    /TOOL_FORMAT_RECOVERY_EXHAUSTED.*STREAM_INVALID_TOOL_CALL/);
  assert.deepEqual(corrections, [1, 2, 3]);
  assert.equal(requests, 1 + corrections.length); assert(!nativeCalls.includes('write_file'));
  assert.deepEqual(events, ['task_error']); assert.equal(workspaceAdmission.activeCount(), 0);
});
await test('工具参数必须为对象，禁止数组/null与缺失工具名', async () => {
  for (const part of [call(0, 'read_file', '[]'), call(0, 'read_file', 'null'), call(0, '', '{}')]) {
    globalThis.fetch = async () => sse([tools([part]), '[DONE]']);
    await assert.rejects(chat(), /STREAM_INVALID_TOOL_CALL/);
  }
});
await test('正常双协议工具分片完整聚合，无参数工具可用', async () => {
  globalThis.fetch = async () => sse([tools([call(0, 'read_', '{"path":')]), tools([{ index: 0, function: { name: 'file', arguments: '"src.ts"}' } }]), '[DONE]']);
  const openai = await chat();
  assert.deepEqual(openai.toolCalls, [{ id: 'call_0', name: 'read_file', arguments: { path: 'src.ts' } }]);
  globalThis.fetch = async () => sse([
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool_a', name: 'read_file', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"src.ts"}' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool_b', name: 'git_status', input: {} } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  ]);
  const anthropic = await chat('anthropic');
  assert.equal(anthropic.toolCalls.length, 2); assert.deepEqual(anthropic.toolCalls[1].arguments, {});
});
await test('工具已到达但流异常/EOF时不重试、不执行、无成功返回', async () => {
  for (const broken of [false, true]) {
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      let pulled = false;
      return new Response(new ReadableStream({ pull(controller) {
        if (!pulled) { pulled = true; controller.enqueue(new TextEncoder().encode(frame(tools([call(0, 'write_file', '{"path":"x","content":"y"}')])))); }
        else if (broken) controller.error(new Error('socket lost')); else controller.close();
      } }));
    };
    await assert.rejects(chat(), /STREAM_(INTERRUPTED|INCOMPLETE)/); assert.equal(requests, 1);
  }
});
await test('输出长度截断不能把代码片段或半批工具当成完成', async () => {
  globalThis.fetch = async () => sse([text('代码开头'), { choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]']);
  await assert.rejects(chat(), /STREAM_OUTPUT_INCOMPLETE/);
  globalThis.fetch = async () => sse([{ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }]);
  await assert.rejects(chat('anthropic'), /STREAM_OUTPUT_INCOMPLETE/);
});
await test('空完成响应不冒充有效结论，也不额外请求', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests++; return sse(['[DONE]']); };
  await assert.rejects(chat(), /STREAM_EMPTY_RESPONSE/); assert.equal(requests, 1);
});
await test('400/422普通参数错误不得撤掉工具定义后重试', async () => {
  for (const [status, message] of [[400, 'maximum context length exceeded'], [422, 'invalid model'], [400, 'tools[0].function.parameters: invalid schema']]) {
    let requests = 0;
    globalThis.fetch = async () => { requests++; return new Response(JSON.stringify({ error: { message } }), { status }); };
    await assert.rejects(chat(), new RegExp(`API_${status}`)); assert.equal(requests, 1);
  }
});
await test('工具参数不支持也按400直接报告，不自动改协议重发', async () => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return requests.length === 1 ? new Response(JSON.stringify({ error: { message: "Unrecognized request argument supplied: tools" } }), { status: 400 }) : sse([text('兼容回复'), '[DONE]']);
  };
  await assert.rejects(chat(), /API_400/);
  assert.equal(requests.length, 1);
  assert(requests[0].body.tools.length);
});
await test('HTTP200流错误不污染余额耗尽状态，错误文案可理解', async () => {
  globalThis.fetch = async () => sse([{ type: 'error', error: { message: 'quota exhausted' } }]);
  await assert.rejects(chat(), error => {
    const display = formatProviderFailureMessage(error, '测试供应商');
    assert.match(display, /流式/); assert.match(display, /未完成|中断/); return true;
  });
  assert.notEqual(config.getProviderOverride('deepseek').balance, 0);
});
await test('SSE支持多行data、UTF8字节分片、心跳和尾帧', async () => {
  const bytes = new TextEncoder().encode(': heartbeat\r\nevent: message\r\ndata: {"choices":\r\ndata: [{"delta":{"content":"中文"}}]}\r\n\r\ndata: [DONE]');
  const response = new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } }));
  let received = ''; await consumeSse(response, event => { received += event.choices?.[0]?.delta?.content || ''; });
  assert.equal(received, '中文'); assert.equal(response.body.locked, false);
});
await test('完成标记后主动释放未关闭连接与reader锁', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(frame('[DONE]'))); }, cancel() { cancelled = true; } }));
  await consumeSse(response, () => {});
  assert.equal(cancelled, true); assert.equal(response.body.locked, false);
});
await test('用户停止能取消等待中的流读取并释放连接', async () => {
  const controller = new AbortController(); let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const pending = consumeSse(response, () => {}, controller.signal);
  controller.abort();
  let timeout;
  try {
    await Promise.race([assert.rejects(pending, error => error.name === 'AbortError'), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('取消后仍等待流读取')), 1500); })]);
  } finally { clearTimeout(timeout); }
  assert.equal(cancelled, true); assert.equal(response.body.locked, false);
});
await test('失败请求前的正常网络错误仍保留一次有界重试', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests++; if (requests === 1) throw new TypeError('Failed to fetch'); return sse([text('恢复连接'), '[DONE]']); };
  assert.equal((await chat()).text, '恢复连接'); assert.equal(requests, 2);
});

console.log(`流式可靠性专项：${checks.filter(check => check.passed).length}/${checks.length}通过（离线模拟，无真实Provider请求）`);
if (checks.some(check => !check.passed)) process.exitCode = 1;
