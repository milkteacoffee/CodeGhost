import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { Session } from '../data/types';
import { openAIMessageHistory, streamChatDetailed, type ChatMessage } from '../api/chat';
import { ToolHistoryReplay } from '../api/toolHistoryReplay';
import { copySession } from '../api/sessionFork';
import { sessionHistory } from '../api/sessionHistory';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { parseStartupSessions } from '../api/sessionStartup';
import { readUsageLedger } from '../api/usageLedger';

const storage = new Map<string, string>();
let reads = 0;
const invoke = createPersistentKvFixture(async command => {
  if (command === 'get_api_key') return 'fixture-key';
  // 明确模拟独立工作区没有权限文件；不能用null冒充宿主的文件存在性响应。
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') { reads++; return { success: true, data: 'FRESH_FILE_ANCHOR' }; }
  return null;
});
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { dispatchEvent: () => true, __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });

const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
const { runAgent } = await import('../api/agent');
const target = { providerId: 'oneapi', model: 'deepseek-v4.1-flash' };
const exchange = (id: string, content: string): ChatMessage => ({ role: 'assistant', content: '历史读取',
  reasoningReplay: { ...target, protocol: 'openai', content: 'HISTORICAL_NATIVE_REASONING' },
  toolExchange: [{ call: { id, name: 'read_file', arguments: { path: 'old.ts' } }, content, isError: false }] });

function assertPairs(messages: any[]): void {
  const seen = new Set<string>();
  let pending = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool') {
      assert.ok(pending.delete(message.tool_call_id), '工具结果必须对应紧邻的唯一调用');
      continue;
    }
    assert.equal(pending.size, 0, '每个调用都要在下一条普通消息前收到结果');
    for (const call of message.tool_calls ?? []) {
      assert.ok(call.id && !seen.has(call.id), '历史调用标识不可为空或重复');
      seen.add(call.id); pending.add(call.id);
    }
  }
  assert.equal(pending.size, 0);
}

test('重复或空历史调用标识只修复请求投影，结果严格一一配对，原始记录不变', () => {
  const messages = [exchange('call_0', 'FIRST'), exchange('call_0', 'SECOND'), exchange('', 'THIRD'),
    exchange('call_cg_history_1', 'RESERVED')];
  const original = structuredClone(messages);
  const projected = openAIMessageHistory(messages, target);
  assertPairs(projected);
  assert.deepEqual(projected.filter(item => item.role === 'tool').map(item => item.content), ['FIRST', 'SECOND', 'THIRD', 'RESERVED']);
  assert.notEqual((projected[0].tool_calls as Array<{ id: string }>)[0].id, 'call_0');
  assert.equal((projected[2].tool_calls as Array<{ id: string }>)[0].id, 'call_0', '最新原生调用保留上游标识，只修旧碰撞');
  assert.equal(projected.at(-1)?.tool_call_id, 'call_cg_history_1');
  assert.deepEqual(openAIMessageHistory(messages, target), projected);
  assert.deepEqual(messages, original);
});

test('真实本地HTTP：复制落盘的长历史遭明确配对400后仅恢复一次，原生新工具闭环不降档、不重跑旧工具', async () => {
  const requests: any[] = [];
  const waits: any[] = [];
  let fixtureFailure: unknown;
  const oldOutput = 'OLD_FILE_ANCHOR' + 'x'.repeat(2_200_000);
  const server = createServer(async (request, response) => {
    try {
      let raw = '';
      for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 5_000_000); }
      const body = JSON.parse(raw); requests.push(body);
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer fixture-key');
      assert.equal(body.model, target.model);
      assert.equal(body.thinking.type, 'enabled');
      assert.equal(body.reasoning_effort, 'max');
      assertPairs(body.messages);
      assert.ok(JSON.stringify(body.messages).includes(oldOutput), '历史工具原文不得丢弃或截断');
      if (body.messages.some((message: any) => message.tool_call_id === 'old-call')) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'tool calls and tool results do not match, please start a new conversation and retry' } }));
        return;
      }
      const currentResult = body.messages.find((message: any) => message.tool_call_id === 'fresh-call');
      const delta = currentResult ? { content: '项目分析完成', reasoning_content: 'FINAL_NATIVE_REASONING' }
        : { reasoning_content: 'CURRENT_NATIVE_REASONING', tool_calls: [{ index: 0, id: 'fresh-call', type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: 'fresh.ts' }) } }] };
      if (currentResult) {
        assert.match(currentResult.content, /FRESH_FILE_ANCHOR/);
        assert.ok(body.messages.some((message: any) => message.reasoning_content === 'CURRENT_NATIVE_REASONING'));
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: currentResult ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { fixtureFailure = error; response.writeHead(500); response.end('fixture assertion failed'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    assert.equal(String(input), 'https://fixture.invalid/v1/chat/completions');
    return originalFetch(`http://127.0.0.1:${port}/v1/chat/completions`, init);
  };
  saveProviderOverride(target.providerId, { nativeOutput: false, enabled: true, baseUrl: 'https://fixture.invalid/v1', models: [target.model] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [target.providerId], modelOrder: {} });
  const source: Session = { id: 'original', title: '项目开发', model: target.model, time: '12:00', meta: '', status: 'done', badge: ['done', '完成'],
    workspacePath: 'D:/fixture', files: [], messages: [{ t: 'user', text: '读取旧文件' },
      { t: 'text', text: '历史分析完成', contextMessages: [exchange('old-call', oldOutput), { role: 'assistant', content: '历史分析完成' }] }] };
  const original = structuredClone(source);
  const copied = copySession(source, { id: 'copy' });
  const restored = parseStartupSessions(serializeSessionStorage({ work: [copied] }))!.work[0];
  const restoredBefore = structuredClone(restored);
  const beforeReads = reads;
  try {
    const result = await runAgent('继续读取并解释项目文件，不修改文件', { ...target, sessionId: restored.id, workspacePath: restored.workspacePath,
      apiKey: 'fixture-key', mode: 'fullauto', useSelectedModel: true, reasoningLevel: '最高', maxContextTokens: 1_000_000, maxIterations: 3,
      history: sessionHistory(restored.messages), onRetryWait: event => waits.push(event) });
    assert.equal(fixtureFailure, undefined);
    assert.equal(result.text, '项目分析完成');
    assert.equal(requests.length, 3, '一次拒绝、一次兼容续接、一次原生工具结果回传');
    assert.ok(requests.every(request => request.max_tokens === requests[0].max_tokens && request.max_tokens > 1));
    assert.ok(requests.every(request => request.messages.some((message: any) => message.reasoning_content === 'HISTORICAL_NATIVE_REASONING')));
    assert.equal(reads - beforeReads, 1, '只执行新工具一次，绝不重跑历史工具');
    const usage = readUsageLedger().entries.filter(entry => entry.sessionIds.includes(restored.id));
    assert.equal(usage.reduce((count, entry) => count + entry.requests, 0), 3, '兼容请求仍如实计入台账');
    assert.equal(usage.reduce((count, entry) => count + entry.failures, 0), 1);
    assert.ok(waits.some(event => event.source === 'history-replay'));
    assert.equal(result.contextMessages?.filter(message => message.toolExchange?.length).length, 1);
    assert.deepEqual(source, original);
    assert.deepEqual(restored, restoredBefore);
  } finally {
    globalThis.fetch = originalFetch;
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('兼容投影只作用于本轮之前的工具交换，保留成功、失败、参数及原生思考，新调用和其他路由不变', () => {
  const old = exchange('old', 'READ_RESULT');
  old.toolExchange!.push({ call: { id: 'old-failed', name: 'exec_command', arguments: { cmd: 'false' } },
    content: 'FAILED_COMMAND_ANCHOR', isError: true });
  const current = exchange('new', 'CURRENT_RESULT');
  const messages = [old, { role: 'user' as const, content: '继续' }, current];
  const before = structuredClone(messages);
  const replay = new ToolHistoryReplay([old]);
  const route = { ...target, protocol: 'openai' as const };
  const error = new Error('API_400: tool calls and tool results do not match, please start a new conversation and retry');
  assert.equal(replay.project(messages, route), messages);
  assert.equal(replay.recover(error, messages, route), 2);
  const projected = replay.project(messages, route);
  assert.equal(projected[0].toolExchange, undefined);
  assert.match(String(projected[0].content), /READ_RESULT/);
  assert.match(String(projected[0].content), /FAILED_COMMAND_ANCHOR/);
  assert.ok(String(projected[0].content).includes(JSON.stringify(old.toolExchange)));
  assert.deepEqual(projected[0].reasoningReplay, old.reasoningReplay);
  assert.equal(projected[2], current);
  assertPairs(openAIMessageHistory(projected, target));
  assert.equal(replay.recover(error, messages, route), 0);
  assert.equal(replay.project(messages, { ...route, model: 'another' }), messages);
  assert.equal(replay.project(messages, { ...route, providerId: 'another' }), messages);
  assert.equal(replay.recover(error, messages, { ...route, protocol: 'anthropic' }), 0);
  assert.equal(replay.recover(error, messages, { ...route, protocol: 'responses' }), 0);
  assert.deepEqual(messages, before);
});

test('明确配对拒绝最多兼容一次；普通400、当前轮工具错误、单次上限与取消均不盲重试', async () => {
  saveProviderOverride(target.providerId, { enabled: true, baseUrl: 'https://fixture.invalid/v1', models: [target.model] });
  const originalFetch = globalThis.fetch;
  const error = 'tool calls and tool results do not match, please start a new conversation and retry';
  try {
    for (const scenario of [
      { detail: error, historical: true, expected: 2 },
      { detail: 'unsupported tool schema', historical: true, expected: 1 },
      { detail: 'invalid parameter', historical: true, expected: 1 },
      { detail: error, historical: false, expected: 1 },
      { detail: error, historical: true, expected: 1, maxAttempts: 1 },
      { detail: error, historical: true, expected: 1, requestLimit: 1 },
      { detail: error, historical: true, expected: 1, cancel: true },
    ]) {
      let requests = 0;
      const controller = new AbortController();
      const old = exchange('old-negative', 'UNCHANGED_NEGATIVE_ANCHOR');
      const messages: ChatMessage[] = [old, { role: 'user', content: '继续' }];
      saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [target.providerId], modelOrder: {},
        advanced: { requestLimit: scenario.requestLimit ?? 8 } });
      globalThis.fetch = async () => {
        requests++; return new Response(JSON.stringify({ error: { message: scenario.detail } }), { status: 400 });
      };
      await assert.rejects(streamChatDetailed(target.providerId, target.model, messages, () => {}, controller.signal, [], 'fixture-key',
        undefined, '最高', { singleProvider: true, maxAttempts: scenario.maxAttempts,
          toolHistoryReplay: new ToolHistoryReplay(scenario.historical ? [old] : []),
          onRetryWait: event => { if (scenario.cancel && event.phase === 'waiting') controller.abort(); } }));
      assert.equal(requests, scenario.expected, JSON.stringify(scenario));
      assert.equal(old.toolExchange?.[0].content, 'UNCHANGED_NEGATIVE_ANCHOR');
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('同一原生响应重复调用标识在任何工具执行之前明确拒绝', async () => {
  const originalFetch = globalThis.fetch;
  const beforeReads = reads;
  globalThis.fetch = async () => new Response('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [0, 1].map(index => ({
    index, id: 'ambiguous-id', type: 'function', function: { name: 'read_file', arguments: '{"path":"file.ts"}' },
  })) }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
  try {
    await assert.rejects(runAgent('读取文件', { ...target, apiKey: 'fixture-key', useSelectedModel: true }), /STREAM_INVALID_TOOL_CALL/);
    assert.equal(reads, beforeReads);
  } finally { globalThis.fetch = originalFetch; }
});
