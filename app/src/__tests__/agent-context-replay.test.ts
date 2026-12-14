import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { Session } from '../data/types';

const storage = new Map<string, string>();
const file = 'PROJECT_FILE_ANCHOR ' + '跨轮需要保留的文件内容'.repeat(200);
const invoked: string[] = [];
let commandAttempts = 0;
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: createPersistentKvFixture(async command => {
  invoked.push(command);
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'read_file') return { success: true, data: file };
  if (command === 'exec_command') { commandAttempts++; return { success: commandAttempts > 1, stdout: '', stderr: commandAttempts === 1 ? '合成普通指令失败' : '',
    exit_code: commandAttempts === 1 ? 1 : 0, workspace_changes: { paths: [], total: 0, complete: true } }; }
  return null;
}) } } } });
Object.assign(window, { __TAURI_INTERNALS__: { invoke: window.__TAURI__!.core!.invoke } });
const { runAgent } = await import('../api/agent');
const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
const { sessionHistory } = await import('../api/sessionHistory');
const { serializeSessionStorage } = await import('../api/sessionPersistence');
const { parseStartupSessions } = await import('../api/sessionStartup');
const { sessionContextUsage } = await import('../api/contextUsage');
saveProviderOverride('qwen', { enabled: true, models: ['fixture'] });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
const requests: Array<{ messages: Array<{ role: string; content: string; tool_calls?: Array<{ id: string }>; tool_call_id?: string }> }> = [];
const replies = [{ tool_calls: [{ index: 0, id: 'read-context', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/example.ts' }) } }] },
  { content: '第一轮读取完成' }, { content: '第二轮依据文件回答' }];
const originalFetch = globalThis.fetch;
let failAfterRead = false;
globalThis.fetch = async (_url, init) => {
  requests.push(JSON.parse(String(init?.body)));
  if (failAfterRead && replies.length === 0) return new Response('合成模型请求断开后的不可重试错误', { status: 400 });
  const delta = replies.shift() ?? { content: '第二轮依据文件回答' };
  const separator = String.fromCharCode(10, 10);
  return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: requests.length < 3 ? 2000 : 10, completion_tokens: 20 } }) + separator + 'data: [DONE]' + separator,
  { headers: { 'content-type': 'text/event-stream' } });
};
const snapshots: import('../api/contextUsage').ContextUsage[] = [];
const options = { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', mode: 'fullauto' as const,
  maxIterations: 3, maxContextTokens: 200000, useSelectedModel: true,
  onContextUsage: (usage: import('../api/contextUsage').ContextUsage) => { snapshots.push(usage); } };
try {
  const first = await runAgent('只读 src/example.ts 后简要回答，不修改文件', options);
  assert.equal(first.text, '第一轮读取完成');
  assert.ok(snapshots.every(usage => Number.isSafeInteger(usage.observedAt)));
  const live = sessionContextUsage(snapshots.at(-1), { messages: [{ t: 'user', text: '读取项目' }] },
    { active: true, startedAt: new Date(snapshots[0].observedAt!).toISOString(), streamText: first.text })!;
  assert.equal(live.categories.systemTools, snapshots.at(-1)!.categories.systemTools);
  assert.ok(live.estimatedTotal > snapshots.at(-1)!.estimatedTotal);
  assert.equal(live.reportedTotal, undefined);
  assert.ok(invoked.includes('read_file'));
  assert.equal(first.contextMessages?.filter(message => message.toolExchange?.length).length, 1);
  assert.ok(first.contextMessages?.every(message => message.role !== 'system'));
  const session: Session = { id: 'replay', title: '回放夹具', model: 'fixture', time: '', status: 'done',
    badge: ['done', '已完成'], meta: '', chips: [], files: [], contextUsage: snapshots.at(-1),
    messages: [{ t: 'user', text: '只读 src/example.ts 后简要回答，不修改文件' },
      { t: 'text', text: first.text, contextMessages: first.contextMessages }] };
  const before = sessionContextUsage(session.contextUsage, session)!.estimatedTotal;
  const restored = parseStartupSessions(serializeSessionStorage({ work: [session] }))!.work[0];
  assert.match(JSON.stringify(sessionHistory(restored.messages)), /PROJECT_FILE_ANCHOR/);
  const second = await runAgent('继续解释刚才读取的文件，不要重新读取', { ...options, history: sessionHistory(restored.messages) });
  const request = requests.at(-1)!;
  const tool = request.messages.find(message => message.role === 'tool');
  assert.match(tool!.content, /PROJECT_FILE_ANCHOR/);
  assert.equal(request.messages.find(message => message.tool_calls)?.tool_calls?.[0].id, tool?.tool_call_id);
  assert.equal(request.messages.filter(message => message.content === first.text).length, 1);
  assert.equal(second.contextMessages?.length, 1);
  assert.equal(second.contextMessages?.[0].content, second.text);
  restored.messages.push({ t: 'user', text: '继续解释刚才读取的文件，不要重新读取' },
    { t: 'text', text: second.text, contextMessages: second.contextMessages });
  const after = sessionContextUsage(snapshots.at(-1), restored)!;
  assert.ok(after.estimatedTotal > before);
  assert.equal(after.reportedTotal, undefined);
  assert.equal(snapshots.at(-1)?.reportedTotal, 10);
  assert.equal(invoked.filter(command => command === 'read_file').length, 1);
  assert.equal(requests.length, 3);
  for (const id of ['command-first', 'command-retry']) replies.push({ tool_calls: [{ index: 0, id, type: 'function',
    function: { name: 'exec_command', arguments: JSON.stringify({ cmd: 'git', args: ['status', '--short'] }) } }] });
  replies.push({ content: '查询已完成' });
  const recovered = await runAgent('查询 Git 状态，不修改文件', options);
  assert.equal(recovered.commandWarnings, 1);
  assert.equal(recovered.commandIncomplete, undefined);
  const { projectTaskCompletion } = await import('../api/taskOutcome');
  const completion = projectTaskCompletion(recovered, recovered.toolCalls);
  assert.equal(completion.status, 'done'); assert.equal(completion.badge[0], 'warning');
  const interrupted: import('../api/chat').ChatMessage[][] = [];
  replies.push({ tool_calls: [{ index: 0, id: 'read-before-error', type: 'function',
    function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/example.ts' }) } }] });
  failAfterRead = true;
  await assert.rejects(runAgent('读取文件后继续分析', { ...options, onInterruptedContext: messages => interrupted.push(messages) }), /400|合成/);
  assert.equal(interrupted.length, 1);
  assert.match(JSON.stringify(interrupted[0]), /PROJECT_FILE_ANCHOR/);
  assert.ok(interrupted[0].every(message => message.role !== 'system'));
  const { interruptedDesktopResponse } = await import('../api/desktopFailure');
  const partial = interruptedDesktopResponse({}, { cancelled: false, runId: 'interrupted', taskWorkspacePath: 'D:/fixture', time: '12:00', contextMessages: interrupted[0] })!;
  assert.equal(partial.partialResponse, true);
  const failedSession = { ...session, status: 'err' as const, badge: ['err', '失败'] as [string, string],
    messages: [{ t: 'user' as const, text: '读取文件后继续分析' }, partial] };
  const failedRestored = parseStartupSessions(serializeSessionStorage({ work: [failedSession] }))!.work[0];
  assert.match(JSON.stringify(sessionHistory(failedRestored.messages)), /PROJECT_FILE_ANCHOR/);
  assert.equal(sessionHistory(failedRestored.messages).filter(message => message.toolExchange?.length).length, 1);
  assert.ok(sessionContextUsage(failedRestored.contextUsage, failedRestored)!.categories.systemTools > 0);
  failAfterRead = false;
  const readsBeforeContinuation = invoked.filter(command => command === 'read_file').length;
  await runAgent('根据刚才的文件继续，不要重读', { ...options, history: sessionHistory(failedRestored.messages) });
  assert.match(JSON.stringify(requests.at(-1)), /PROJECT_FILE_ANCHOR/);
  assert.equal(invoked.filter(command => command === 'read_file').length, readsBeforeContinuation);
  replies.push({ tool_calls: [{ index: 0, id: 'read-before-observer-error', type: 'function',
    function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/example.ts' }) } }] });
  failAfterRead = true;
  await assert.rejects(runAgent('读取文件后继续分析', { ...options, onInterruptedContext: () => { throw new Error('观察器错误不能替换原始模型错误'); } }), /400|合成/);
  await assert.rejects(runAgent('没有工具结果的首次请求失败', { ...options, onInterruptedContext: () => assert.fail('空历史不能制造工具上下文') }), /400|合成/);
  await assert.rejects(runAgent('没有观察器也须保留原始失败', options), /400|合成/);
  console.log('PASS 生产Agent两轮协议：工具原文和配对落盘恢复，累计上下文不随最近请求输入归零，无重复历史');
} finally { globalThis.fetch = originalFetch; }
