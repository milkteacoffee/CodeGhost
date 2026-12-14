import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async (command, args) => command === 'get_api_key' ? `synthetic-${args?.providerId}` : null) } } });
const config = await import('../api/providerConfig');
const { streamChatDetailed, normalizeAbortFailure } = await import('../api/chat');
const { persistentStorage } = await import('../api/persistentKv');
const { canReconnectInterrupted, reconnectAttemptLimit } = await import('../api/providerReconnect');
const { modelBaseUrlInput, modelHttpConsentOrigin, prepareModelCatalog } = await import('../api/modelCatalogDiscovery');
const reset = () => {
  persistentStorage.setItem('codeghost.endpoint-health.v1', '{}');
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [], modelOrder: {}, advanced: {} });
  config.saveProviderOverride('deepseek', { enabled: true, models: ['fixture'], failureCount: 0, balance: undefined });
};
const success = () => new Response('data: {"choices":[{"delta":{"content":"complete"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const partial = () => new Response('data: {"choices":[{"delta":{"content":"partial","tool_calls":[{"index":0,"id":"not-executed","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":"}}]}}]}\n\n');
const request = (extra: Parameters<typeof streamChatDetailed>[9] = {}) => streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: 'test' }], () => {}, undefined, [], 'synthetic', undefined, undefined, { reconnectInterruptedStreams: true, ...extra });

test('HTTP局域网需显式来源确认，换端口/来源重新确认，目录参数贯通', () => {
  for (const base of ['http://192.168.1.23:8080/v1', 'http://10.0.0.8/v1', 'http://172.16.2.3:3000/v1', 'http://relay.internal:8080/v1']) {
    const origin = new URL(base).origin;
    assert.equal(modelHttpConsentOrigin(base), origin);
    assert.match(modelBaseUrlInput(base).error, /HTTP 明文连接/);
    assert.equal(modelBaseUrlInput(base, origin).error, '');
    const ready = prepareModelCatalog({ providerId: 'oneapi-test', apiKey: 'synthetic', baseUrl: base, insecureHttpOrigin: origin, protocol: 'openai', headers: {} });
    assert.equal(ready.ready, true);
    if (ready.ready) assert.equal(ready.request.insecureHttpOrigin, origin);
    assert.ok(modelBaseUrlInput(base, 'http://other.internal').error);
  }
  for (const base of ['http://user:pass@192.168.1.23/v1', 'http://192.168.1.23/v1?key=x', 'http://192.168.1.23/v1#x', 'file:///tmp']) assert.equal(modelHttpConsentOrigin(base), '');
  assert.equal(modelBaseUrlInput('http://127.0.0.1:8080/v1').error, '');
});

test('重连只接受传输故障，默认4次重连且遵守显式次数', () => {
  reset();
  assert.equal(reconnectAttemptLimit(true, 3), 5);
  assert.equal(reconnectAttemptLimit(false, 3), 3);
  assert.equal(reconnectAttemptLimit(true, 3, 1), 1);
  config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), advanced: { attemptsPerProvider: 2 } });
  assert.equal(reconnectAttemptLimit(true, 2), 2);
  for (const code of ['STREAM_INCOMPLETE', 'STREAM_INTERRUPTED: connection reset', 'STREAM_IDLE_TIMEOUT', 'TRANSPORT_NETWORK: failed', 'TRANSPORT_TIMEOUT', 'API_503: unavailable', 'API_408: timeout']) assert.equal(canReconnectInterrupted(new Error(code)), true, code);
  for (const code of ['STREAM_INVALID_TOOL_CALL', 'STREAM_OUTPUT_INCOMPLETE', 'STREAM_TEXT_TOO_LARGE', 'API_401', 'API_401: failed to fetch', 'API_400', 'TRANSPORT_TLS', 'error sending request: TLS certificate failed']) assert.equal(canReconnectInterrupted(new Error(code)), false, code);
});

test('收到部分正文和工具参数后4次重连，未执行工具、不拼接半段回复', async () => {
  reset(); let calls = 0; const outputs: string[] = []; const completed: string[] = []; const waits: string[] = [];
  const original = Math.random; Math.random = () => 0;
  try {
    globalThis.fetch = async () => ++calls < 5 ? partial() : success();
    const result = await streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: 'test' }], text => outputs.push(text), undefined, [], 'synthetic', () => {}, undefined,
      { reconnectInterruptedStreams: true, onRequestCompleted: event => completed.push(event.outcome), onRetryWait: event => waits.push(event.source) });
    assert.equal(calls, 5); assert.equal(result.text, 'complete'); assert.deepEqual(result.toolCalls, []);
    assert.equal(outputs.filter(text => text === '').length, 4);
    assert.equal(completed.filter(outcome => outcome === 'failure').length, 4);
    assert.equal(completed.at(-1), 'success'); assert.ok(waits.every(source => source === 'reconnect'));
  } finally { Math.random = original; }
});

test('断联重试耗尽明确失败；请求预算和停止信号不可绕过', async () => {
  reset(); let calls = 0; const original = Math.random; Math.random = () => 0;
  try {
    globalThis.fetch = async () => { calls++; return partial(); };
    await assert.rejects(request(), error => error instanceof Error && /STREAM_/.test(error.message) && (error as Error & { providerReconnectHandled: boolean }).providerReconnectHandled); assert.equal(calls, 5);
    reset(); calls = 0; config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), advanced: { requestLimit: 2 } });
    await assert.rejects(request(), /STREAM_|BUDGET/); assert.equal(calls, 2);
    reset(); calls = 0; const controller = new AbortController();
    await assert.rejects(streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: 'test' }], () => {}, controller.signal, [], 'synthetic', undefined, undefined,
      { reconnectInterruptedStreams: true, onRetryWait: event => { if (event.phase === 'waiting') controller.abort(); } }), /Abort|abort|Stopped/);
    assert.equal(calls, 1);
    reset(); calls = 0; globalThis.fetch = async () => { calls++; return new Response('denied', { status: 401 }); };
    await assert.rejects(request(), /API_401/); assert.equal(calls, 1);
  } finally { Math.random = original; }
});

test('默认非Agent流不重放，格式与长度失败不自动重试', async () => {
  reset(); let calls = 0;
  globalThis.fetch = async () => { calls++; return partial(); };
  await assert.rejects(request({ reconnectInterruptedStreams: false }), /STREAM_/); assert.equal(calls, 1);
  for (const response of [
    'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"bad","type":"function","function":{"name":"write_file","arguments":"not-json"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
  ]) {
    reset(); calls = 0; globalThis.fetch = async () => { calls++; return new Response(response); };
    await assert.rejects(request(), /STREAM_/); assert.equal(calls, 1);
  }
});

test('传输建立失败和网关503支持相同有界恢复', async () => {
  const original = Math.random; Math.random = () => 0;
  try {
    for (const kind of ['fetch', '503']) {
      reset(); let calls = 0;
      globalThis.fetch = async () => {
        if (++calls === 5) return success();
        if (kind === 'fetch') throw new TypeError('Failed to fetch');
        return new Response('temporarily unavailable', { status: 503 });
      };
      assert.equal((await request()).text, 'complete'); assert.equal(calls, 5);
    }
  } finally { Math.random = original; }
});

test('无输出重连耗尽后仅按授权队列切换，部分输出和请求预算仍阻断', async () => {
  for (const scenario of ['authorized', 'disabled', 'partial', 'budget'] as const) {
    reset();
    config.saveProviderOverride('qwen', { enabled: true, models: ['backup'], failureCount: 0, balance: undefined });
    config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: scenario !== 'disabled',
      providerOrder: ['deepseek', 'qwen'], modelOrder: { deepseek: ['fixture'], qwen: ['backup'] },
      advanced: { attemptsPerProvider: 1, requestLimit: scenario === 'budget' ? 1 : 3 } });
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const failures: string[] = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
      return String(url).includes('deepseek')
        ? scenario === 'partial' ? partial() : new Response('unavailable', { status: 503 })
        : success();
    };
    if (scenario === 'authorized') {
      const result = await request({ onFailover: event => { failures.push(event.to.providerId); } });
      assert.equal(result.providerId, 'qwen');
      assert.equal(result.model, 'backup');
      assert.deepEqual(failures, ['qwen']);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].authorization, 'Bearer synthetic');
      assert.equal(calls[1].authorization, 'Bearer synthetic-qwen', '跨供应商独立读取目标凭据');
    } else {
      await assert.rejects(request(), scenario === 'partial' ? /STREAM_/ : /API_503/);
      assert.equal(calls.length, 1, '未授权、部分输出或预算不足不得切换');
    }
  }
});

test('原生网络错误识别与旧只读恢复不叠加重试', async () => {
  const { createReadStageRecovery, markStreamInterruption } = await import('../api/readStageRecovery');
  for (const message of ['error sending request for url (https://fixture.invalid)', 'connection reset', 'request timed out']) assert.equal(canReconnectInterrupted(new Error(message)), true);
  assert.equal(canReconnectInterrupted('Failed to fetch'), false);
  assert.equal(canReconnectInterrupted(Object.assign(new Error('API_503'), { errorResponseIncomplete: true })), false);
  const recovery = createReadStageRecovery(); recovery.attempted('read_file'); recovery.completed('read_file', true);
  const error = Object.assign(markStreamInterruption(new Error('STREAM_INTERRUPTED')), { providerReconnectHandled: true });
  assert.equal(recovery.recover(error), false);
  assert.equal(recovery.recover(markStreamInterruption(new Error('STREAM_INTERRUPTED'))), true);
});

test('默认五次失败后跨协议接续已提交的工具回执', async () => {
  reset();
  config.saveProviderOverride('anthropic', { enabled: true, models: ['backup'], failureCount: 0, balance: undefined });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true,
    providerOrder: ['deepseek', 'anthropic'], modelOrder: { deepseek: ['fixture'], anthropic: ['backup'] } });
  const history: Parameters<typeof streamChatDetailed>[2] = [
    { role: 'system', content: 'SYSTEM_ANCHOR' }, { role: 'user', content: 'GOAL_ANCHOR' },
    { role: 'assistant', content: '读完文件', toolExchange: [{
      call: { id: 'toolu_fixture', name: 'read_file', arguments: { path: 'sample.txt' } },
      content: 'TOOL_RECEIPT_ANCHOR', isError: false,
    }] },
    { role: 'user', content: 'CONTINUE_ANCHOR' },
  ];
  const before = structuredClone(history);
  const hosts: string[] = [];
  const observed: string[] = [];
  const original = Math.random;
  Math.random = () => 0;
  try {
    globalThis.fetch = async (url, init) => {
      const host = new URL(String(url)).hostname;
      hosts.push(host);
      if (host === 'api.deepseek.com') return new Response('temporarily unavailable', { status: 503 });
      const body = JSON.parse(String(init?.body));
      assert.equal(new Headers(init?.headers).get('x-api-key'), 'synthetic-anthropic');
      assert.match(body.system, /SYSTEM_ANCHOR/);
      assert.match(JSON.stringify(body.messages), /GOAL_ANCHOR.*CONTINUE_ANCHOR/);
      const blocks = body.messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content : []);
      const call = blocks.find((block: { type: string }) => block.type === 'tool_use');
      const receipt = blocks.find((block: { type: string }) => block.type === 'tool_result');
      assert.equal(receipt.tool_use_id, call.id);
      assert.deepEqual(call.input, { path: 'sample.txt' });
      assert.equal(receipt.content, 'TOOL_RECEIPT_ANCHOR');
      const events = [
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'BACKUP_OK' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
    };
    const result = await streamChatDetailed('deepseek', 'fixture', history, () => {}, undefined,
      [{ name: 'read_file', description: 'fixture', inputSchema: { type: 'object' } }], 'synthetic',
      undefined, undefined, { reconnectInterruptedStreams: true, onRequestCompleted: event => observed.push(event.outcome) });
    assert.equal(result.text, 'BACKUP_OK');
    assert.deepEqual(hosts, [...Array(5).fill('api.deepseek.com'), 'api.anthropic.com']);
    assert.deepEqual(observed, [...Array(5).fill('failure'), 'success']);
    assert.deepEqual(history, before);
  } finally { Math.random = original; }
});

test('Agent 草稿可替换时，跨站清空半段正文与未提交的工具调用', async () => {
  reset();
  config.saveProviderOverride('qwen', { enabled: true, models: ['backup-draft'], failureCount: 0, balance: undefined });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'],
    modelOrder: { deepseek: ['fixture'], qwen: ['backup-draft'] }, advanced: { attemptsPerProvider: 1 } });
  const drafts: string[] = [];
  globalThis.fetch = async url => String(url).includes('deepseek') ? partial() : success();
  const result = await streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: '继续' }],
    text => drafts.push(text), undefined, [], 'synthetic', undefined, undefined,
    { reconnectInterruptedStreams: true, replaceInterruptedDraft: true });
  assert.equal(result.providerId, 'qwen');
  assert.deepEqual(drafts, ['partial', '', 'complete']);
  assert.deepEqual(result.toolCalls, []);
});

test('响应头超时直接接续已授权备用模型', async () => {
  reset();
  config.saveProviderOverride('qwen', { enabled: true, models: ['backup-timeout'], failureCount: 0, balance: undefined });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'],
    modelOrder: { deepseek: ['fixture'], qwen: ['backup-timeout'] } });
  let requests = 0;
  globalThis.fetch = async url => {
    requests++;
    if (String(url).includes('deepseek')) throw new Error('TRANSPORT_TIMEOUT: synthetic response header timeout');
    return success();
  };
  const reply = await request();
  assert.equal(reply.providerId, 'qwen');
  assert.equal(requests, 2);
});

test('连续空响应触发熔断，冷却内没有上游请求', async () => {
  reset();
  const { ModelResponseDegraded } = await import('../api/modelResponseQuality');
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response('data: [DONE]\n\n'); };
  const options = { logSessionId: 'synthetic-quality-session', protectModelResponse: true };
  await assert.rejects(request(options), /STREAM_EMPTY_RESPONSE/);
  await assert.rejects(request(options), ModelResponseDegraded);
  await assert.rejects(request(options), ModelResponseDegraded);
  assert.equal(requests, 2);
});

test('原生取消诊断保留细节，未知流异常不会伪造已完成结果', async () => {
  assert.match(normalizeAbortFailure(new DOMException('aborted', 'AbortError'), true).message, /已收到部分输出/);
  assert.match(normalizeAbortFailure(new DOMException('socket timed out', 'AbortError'), false).message, /socket timed out/);
  for (const hadBytes of [false, true]) {
    reset(); let step = 0;
    globalThis.fetch = async () => new Response(new ReadableStream({ pull(controller) {
      if (hadBytes && step++ === 0) controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
      else controller.error('connection reset');
    } }));
    await assert.rejects(request({ maxAttempts: 1 }), hadBytes ? /STREAM_INTERRUPTED/ : /TRANSPORT_NETWORK/);
  }
});

test('已发送请求取消时立即保留一次用量观察，晚到响应不重复记账', async () => {
  reset();
  const controller = new AbortController();
  const outcomes: string[] = [];
  let started!: () => void;
  let finish!: (response: Response) => void;
  const sent = new Promise<void>(resolve => { started = resolve; });
  globalThis.fetch = async () => { started(); return new Promise<Response>(resolve => { finish = resolve; }); };
  const pending = streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: 'test' }], () => {},
    controller.signal, [], 'synthetic', undefined, undefined,
    { reconnectInterruptedStreams: true, onRequestCompleted: event => { outcomes.push(event.outcome); } });
  await sent;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(outcomes, ['cancelled']);
  finish(success());
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(outcomes, ['cancelled'], '取消后的清理和晚到响应不得重复结算');
});
