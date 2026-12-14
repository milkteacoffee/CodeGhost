import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { Session } from '../data/types';
import { copySession } from '../api/sessionFork';
import { prepareSessionTurn } from '../api/sessionTurn';
import { sessionHistory } from '../api/sessionHistory';
import { estimateConversationTokens } from '../api/agentContextWindow';
import { parseStartupSessions } from '../api/sessionStartup';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { openAIMessageHistory, streamChatDetailed, type ChatMessage } from '../api/chat';

const storage = new Map<string, string>();
const invoke = createPersistentKvFixture(async command => {
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') return { success: true, data: 'PROJECT_FILE_ANCHOR' };
  return null;
});
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { dispatchEvent: () => true, __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });

const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
const { runAgent } = await import('../api/agent');
const target = { providerId: 'oneapi', model: 'deepseek-v4.1-flash' };
saveProviderOverride(target.providerId, { enabled: true, baseUrl: 'https://fixture.invalid/v1',
  models: [target.model, 'relay-alias'] });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [target.providerId], modelOrder: {} });

function response(delta: Record<string, unknown>): Response {
  return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
    + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

test('空的原生思考仍是有效协议字段，跨模型和跨供应商不得回放', () => {
  const route = { ...target, model: 'relay-alias' };
  const messages: ChatMessage[] = [{ role: 'assistant', content: '历史结果',
    reasoningReplay: { ...route, protocol: 'openai', content: '' } }];
  assert.equal(openAIMessageHistory(messages, route)[0].reasoning_content, '');
  assert.equal(openAIMessageHistory(messages, { ...route, model: 'another-alias' })[0].reasoning_content, undefined);
  assert.equal(openAIMessageHistory(messages, { ...route, providerId: 'other' })[0].reasoning_content, undefined);
});

test('DeepSeek旧历史补齐缺失字段，不伪造或跨路由复用思考，不影响其他协议', () => {
  const messages: ChatMessage[] = [{ role: 'system', content: '规则' }, { role: 'user', content: '需求' },
    { role: 'assistant', content: '', toolExchange: [{ call: { id: 'legacy-call', name: 'read_file', arguments: { path: 'src/a.ts' } },
      content: 'LEGACY_FILE_ANCHOR', isError: false }] },
    { role: 'assistant', content: '旧版完成结果', reasoningReplay: { providerId: 'other', model: 'other', protocol: 'openai', content: 'PRIVATE_OTHER_REASONING' } }];
  const original = structuredClone(messages);
  const history = openAIMessageHistory(messages, target);
  assert.ok(history.filter(message => message.role === 'assistant').every(message => message.reasoning_content === ''));
  assert.ok(history.filter(message => message.role !== 'assistant').every(message => !Object.hasOwn(message, 'reasoning_content')));
  assert.equal(history.find(message => message.role === 'tool')?.content, 'LEGACY_FILE_ANCHOR');
  assert.ok(!JSON.stringify(history).includes('PRIVATE_OTHER_REASONING'));
  assert.ok(openAIMessageHistory(messages, { ...target, model: 'fixture' }).every(message => !Object.hasOwn(message, 'reasoning_content')));
  assert.deepEqual(messages, original);
});

test('中转别名按实际收到的原生字段保留思考，不能仅靠模型名称决定是否保存', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({ content: '结果', reasoning_content: 'RAW_ALIAS_REASONING' });
  try {
    const route = { ...target, model: 'relay-alias' };
    const result = await streamChatDetailed(route.providerId, route.model, [{ role: 'user', content: '需求' }], () => {},
      undefined, [], 'fixture-key', undefined, undefined, { singleProvider: true });
    assert.deepEqual(result.reasoningReplay, { ...route, protocol: 'openai', content: 'RAW_ALIAS_REASONING' });
  } finally { globalThis.fetch = originalFetch; }
});

test('空原生字段不丢失，展示用reasoning不能冒充原生reasoning_content', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({ content: '结果', reasoning_content: '', reasoning: 'DISPLAY_ONLY' });
  try {
    const result = await streamChatDetailed(target.providerId, target.model, [{ role: 'user', content: '需求' }], () => {},
      undefined, [], 'fixture-key', undefined, '最高', { singleProvider: true });
    assert.equal(result.reasoningReplay?.content, '');
    globalThis.fetch = async () => response({ content: '结果', reasoning: 'DISPLAY_ONLY' });
    const display = await streamChatDetailed(target.providerId, target.model, [{ role: 'user', content: '需求' }], () => {},
      undefined, [], 'fixture-key', undefined, '最高', { singleProvider: true });
    assert.equal(display.reasoningReplay, undefined);
  } finally { globalThis.fetch = originalFetch; }
});

test('旧历史复制并落盘恢复后，可通过严格思考协议完成工具调用和后续对话', async () => {
  const sample = '项目上下文'.repeat(10000);
  const sampleTokens = estimateConversationTokens([{ role: 'user', content: sample }]);
  const repeats = Math.round(575000 * 10000 / sampleTokens);
  const source: Session = { id: 'source', title: '开发项目', model: target.model, time: '', status: 'done', badge: ['done', '完成'],
    workspacePath: 'D:/fixture/ModelTest', messages: [
      { id: 'old-user', t: 'user', text: '读取项目文件' },
      { id: 'old-answer', t: 'text', text: '已读取文件', contextMessages: [
        { role: 'assistant', content: '', toolExchange: [{ call: { id: 'old-read', name: 'read_file', arguments: { path: 'src/a.ts' } },
          content: 'LEGACY_FILE_ANCHOR ' + '项目上下文'.repeat(repeats), isError: false }] },
        { role: 'assistant', content: '已读取文件' },
      ] },
    ] };
  const original = structuredClone(source);
  const copied = copySession(source, { id: 'copy' });
  const restored = parseStartupSessions(serializeSessionStorage({ work: [copied] }))!.work[0];
  const historyTokens = estimateConversationTokens(sessionHistory(restored.messages));
  assert.ok(historyTokens > 550_000 && historyTokens < 600_000);
  assert.deepEqual(openAIMessageHistory(sessionHistory(source.messages), target), openAIMessageHistory(sessionHistory(restored.messages), target));
  const requests: Array<{ messages: Array<Record<string, any>>; thinking: { type: string }; reasoning_effort: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const missing = body.messages.find((message: Record<string, unknown>) => message.role === 'assistant'
      && typeof message.reasoning_content !== 'string');
    if (missing) return new Response(JSON.stringify({ error: { message: 'Missing reasoning_content field in the assistant message' } }), { status: 400 });
    if (requests.length === 1) return response({ reasoning_content: '', tool_calls: [{ index: 0, id: 'new-read', type: 'function',
      function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/a.ts' }) } }] });
    return response({ content: '文件分析完成', reasoning_content: 'NEW_NATIVE_REASONING' });
  };
  try {
    const text = '继续读取并分析项目文件，不修改文件';
    const prepared = await prepareSessionTurn({ text }, { session: restored, ...target, maxContextTokens: 1_000_000,
      reasoningLevel: '最高' }, { persist: () => {} });
    const options = { ...target, sessionId: restored.id, workspacePath: restored.workspacePath, apiKey: 'fixture-key',
      mode: 'fullauto' as const, useSelectedModel: true, reasoningLevel: '最高' as const, maxContextTokens: 1_000_000, maxIterations: 3 };
    const result = await runAgent(text, { ...options, history: prepared.history, continuationState: prepared.continuationState });
    assert.equal(result.text, '文件分析完成');
    assert.equal(requests.length, 2);
    assert.ok(requests.every(request => request.thinking.type === 'enabled' && request.reasoning_effort === 'max'));
    assert.ok(requests.every(request => JSON.stringify(request).includes('LEGACY_FILE_ANCHOR')));
    assert.ok(requests.every(request => request.messages.find(message => message.tool_call_id === 'old-read')?.content
      === source.messages[1].contextMessages![0].toolExchange![0].content));
    assert.equal(requests[1].messages.find(message => message.tool_call_id === 'new-read')?.role, 'tool');
    assert.equal(result.contextMessages?.find(message => message.toolExchange?.length)?.reasoningReplay?.content, '');
    restored.messages.push({ t: 'user', text }, { t: 'text', text: result.text, contextMessages: result.contextMessages });
    const again = parseStartupSessions(serializeSessionStorage({ work: [restored] }))!.work[0];
    await runAgent('根据已有工作继续', { ...options, history: sessionHistory(again.messages) });
    assert.equal(requests.length, 3);
    assert.ok(requests[2].messages.some(message => message.reasoning_content === 'NEW_NATIVE_REASONING'));
    assert.equal(requests[2].messages.filter(message => message.tool_call_id === 'old-read').length, 1);
    assert.equal(requests[2].messages.filter(message => message.tool_call_id === 'new-read').length, 1);
    assert.deepEqual(source, original);
  } finally { globalThis.fetch = originalFetch; }
});
