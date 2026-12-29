import assert from 'node:assert/strict';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import type { AgentOptions } from '../api/agentTypes';
import type { ToolCall } from '../api/tools';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import { recoverInterruptedSession } from '../api/sessionRecovery';
import { sessionHistory } from '../api/sessionHistory';
import { sessionToMarkdown } from '../api/sessionExport';

const storage = new Map<string, string>();
let commands = 0;
const observed: unknown[] = [];
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
const invoke = async (command: string) => {
  if (command === 'get_api_key') return 'synthetic-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'exec_command') { commands++; throw new Error('network timeout'); }
  throw new Error('Unexpected native call: ' + command);
};
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } } });
installPersistentKvFixture();
const bodies: any[] = [];
const prompt = { question: '需要记录待办吗？', actions: [{ label: '确认记下', value: 'yes', variant: 'primary' }, { label: '暂不处理', value: 'no', variant: 'ghost' }] };
let replies: Array<string | ToolCall[]> = [];
globalThis.fetch = async (_input, init) => {
  bodies.push(JSON.parse(String(init?.body)));
  const reply = replies.shift() ?? '已收到回答。';
  const delta = typeof reply === 'string' ? { content: reply } : { tool_calls: reply.map((call, index) => ({ index, id: 'call_' + bodies.length + '_' + index,
    type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const base: AgentOptions = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 4,
  autoVerifyAfterEdits: false, interactionMode: 'chat', onApprovalRequest: async () => 'approve' };
const ask = [{ name: 'action_prompt', arguments: prompt }];
let count = 0;
replies = [ask, '已收到确认。'];
const result = await runAgent('请询问我是否记录一个待办', { ...base, onActionPrompt: async received => { count++; assert.equal(received.question, prompt.question); return 'yes'; } });
assert.equal(count, 1); assert.equal(result.toolCalls, 1);
assert.match(JSON.stringify(bodies.at(-1)), /用户选择了：确认记下/);
assert.deepEqual(bodies[0].tools.map((item: any) => item.function.name), ['action_prompt']);

bodies.length = 0; count = 0; replies = [ask, '无法弹出交互，请在消息中回答。'];
await runAgent('请询问我', base);
assert.equal(count, 0); assert.equal(bodies[0].tools?.length ?? 0, 0);
assert.match(JSON.stringify(bodies.at(-1)), /未授权工具/);

bodies.length = 0; replies = [ask, '已取消提问。'];
await runAgent('请询问我', { ...base, onActionPrompt: async () => undefined });
assert.match(JSON.stringify(bodies.at(-1)), /提问已取消/);

const execute = { ...base, interactionMode: 'execute' as const, workspacePath: 'D:/fixture/actions' };
const recommendSecond = [{ name: 'action_prompt', arguments: { ...prompt, actions: [...prompt.actions].reverse() } }];
bodies.length = 0; count = 0; replies = [recommendSecond, '完成。'];
await runAgent('处理待办', { ...execute, onActionPrompt: async () => { count++; return 'no'; } });
assert.equal(count, 0);
assert.equal(bodies.length, 2);
assert.match(JSON.stringify(bodies[0].messages[0]), /直接采用你推荐的方案/);
assert.doesNotMatch(JSON.stringify(bodies[0]), /等待真实选择|等待点击内联卡片/);
assert.match(JSON.stringify(bodies[1]), /模型自动选择：确认记下/);
assert.doesNotMatch(JSON.stringify(bodies[1]), /用户选择了|我选择：/);
bodies.length = 0; replies = [[{ name: 'action_prompt', arguments: { ...prompt, actions: prompt.actions.map(({ label, value }) => ({ label, value })) } }], '我决定保留当前方案。'];
await runAgent('处理待办', execute);
assert.match(JSON.stringify(bodies[1]), /没有唯一推荐项/);
assert.doesNotMatch(JSON.stringify(bodies[1]), /模型自动选择：|用户选择了/);
bodies.length = 0; replies = ['我推荐第一个方案。请您选择方案 A 或 B。', '已按推荐方案处理。'];
await runAgent('处理待办', execute);
assert.match(JSON.stringify(bodies[1]), /自主采用你推荐的方案/);
bodies.length = 0; replies = [recommendSecond, '收到。'];
await runAgent('询问是否记录待办', { ...execute, mode: 'autoedit', onActionPrompt: async () => { count++; return 'no'; } });
assert.equal(count, 1);
assert.match(JSON.stringify(bodies[1]), /用户选择了：暂不处理/);

const answered = { ...prompt, type: 'action_prompt' as const, id: 'history-prompt', status: 'answered' as const, selected: 'yes' };
const session = { id: 'action-history', title: '交互记录', time: '12:00', model: 'test', status: 'done' as const,
  badge: ['done', '完成'] as [string, string], meta: '', chips: [], files: [], messages: [{ t: 'tools' as const, actionPrompt: answered }] };
assert.equal(parsePortableSession(sessionToPortableJson(session)).messages[0].actionPrompt?.selected, 'yes');
session.messages[0].actionPrompt = { ...answered, status: 'pending' } as typeof answered;
assert.equal(parsePortableSession(sessionToPortableJson(session)).messages[0].actionPrompt?.status, 'cancelled');
assert.equal(recoverInterruptedSession(session).messages[0].actionPrompt?.status, 'cancelled');
session.messages[0].actionPrompt = answered;
assert.match(JSON.stringify(sessionHistory(session.messages)), /用户选择了：确认记下/);
assert.match(sessionToMarkdown(session), /用户选择了：确认记下/);
bodies.length = 0; commands = 0;
const push = { name: 'exec_command', arguments: { cmd: 'git', args: ['push'] } };
replies = [[push, push], '外部结果未知，需要核对。'];
await runAgent('执行给定操作', { ...base, interactionMode: 'execute', workspacePath: 'D:/fixture/actions', onToolCall: (call, result) => observed.push({ call, result }) });
assert.equal(commands, 1, '同一批次的未知写结果也不得直接重放：' + JSON.stringify(observed));
assert.match(JSON.stringify(bodies.at(-1)), /REPEATED_TOOL_FAILURE/);
console.log('PASS: action prompt native tool roundtrip, chat tool whitelist, unsupported/cancelled and history');
