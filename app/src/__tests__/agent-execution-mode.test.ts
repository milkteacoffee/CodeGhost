import assert from 'node:assert/strict';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import type { AgentOptions } from '../api/agentTypes';
import type { ToolCall } from '../api/tools';
import { needsApproval } from '../api/agentTypes';
import { toolExecutionMode, withinTaskWorkspace } from '../api/executionAccess';
import { restoreCommandEvidence } from '../api/commandEvidence';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const nativeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  nativeCalls.push({ command, args });
  if (command === 'get_api_key') return 'synthetic-key';
  if (command === 'read_file') return { success: true, data: 'fixture' };
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'write_file') return { success: true, changed: true };
  if (command === 'checkpoint_capture') throw new Error('Outside changes must not enter project checkpoints');
  if (command === 'exec_command') return { success: true, exit_code: 0, stdout: 'fixture-ok', stderr: '',
    sandboxed: args.executionMode !== 'fullauto', workspace_changes: { paths: [], total: 0, complete: true } };
  throw new Error('Unexpected native call: ' + command);
};
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
installPersistentKvFixture();
let replies: Array<string | ToolCall[] | { text: string; tools: ToolCall[] }> = [];
const requestBodies: unknown[] = [];
globalThis.fetch = async (_input, init) => {
  requestBodies.push(JSON.parse(String(init?.body)));
  const reply = replies.shift() ?? '已完成';
  const calls = typeof reply === 'string' ? [] : Array.isArray(reply) ? reply : reply.tools;
  const delta = typeof reply === 'string' ? { content: reply } : { ...(!Array.isArray(reply) ? { content: reply.text } : {}), tool_calls: calls.map((call, index) => ({
    index, id: 'fixture-' + requestBodies.length + '-' + index, type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
  })) };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const options: AgentOptions = { providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'synthetic-key',
  mode: 'fullauto', workspacePath: 'D:/fixture/Chats', autoVerifyAfterEdits: false, maxIterations: 4 };
const command = (name: string): ToolCall[] => [{ name: 'exec_command', arguments: { cmd: 'fixture', args: [name], cwd: 'D:/outside' } }];
const reset = () => { nativeCalls.length = 0; requestBodies.length = 0; };

{
  const { authorizeWebView } = await import('../api/webViewTool');
  const { emptyBrowserSnapshot } = await import('../api/embeddedBrowser');
  const sessionId = 'visual-test';
  const visual = { ...options, sessionId, model: 'test-vision', allowedTools: ['web_view', 'read_file'] };
  const observe = [{ name: 'web_view', arguments: { action: 'observe' } }];
  const png = 'iVBORw0KGgo=';
  let captures = 0;
  const revoke = authorizeWebView(sessionId, {
    visible: () => true, navigate: async () => false,
    snapshot: async () => ({ ...emptyBrowserSnapshot('test'), phase: 'ready', visible: true, url: 'https://example.org/' }),
    capture: async ({ url }) => { captures++; return { url, imageBase64: png, width: 320, height: 480 }; },
  });
  for (const override of [{ model: 'test-text' }, { sessionId: 'another' }, { readOnlySubAgent: true },
    { interactionMode: 'chat' as const }, { allowedTools: ['read_file'] }]) {
    reset();
    replies = [observe, '未查看'];
    await runAgent('查看已授权网页', { ...visual, ...override });
    assert.doesNotMatch(JSON.stringify(requestBodies[0]), /"name":"web_view"/);
    assert.equal(captures, 0);
  }
  reset();
  replies = [observe, '查看完成'];
  const result = await runAgent('查看已授权网页', visual);
  assert.match(JSON.stringify(requestBodies[0]), /"name":"web_view"/);
  assert.equal(captures, 1);
  assert.match(JSON.stringify(requestBodies[1]), /web_observation/);
  assert.ok(JSON.stringify(requestBodies[1]).includes(png));
  assert.ok(!JSON.stringify(result).includes(png));
  reset();
  replies = [observe, '停止查看'];
  await runAgent('查看已授权网页', { ...visual, onModelRequest: () => { if (captures === 2) revoke(); } });
  assert.equal(captures, 2);
  assert.ok(!JSON.stringify(requestBodies).includes(png));
  revoke();
  reset();
}

{
  const { authorizeWebView, webViewGrant } = await import('../api/webViewTool');
  const { createWebObservations } = await import('../api/agentWebObservation');
  const { emptyBrowserSnapshot } = await import('../api/embeddedBrowser');
  const { restrictSubAgentOptions, parseSubAgentTasks } = await import('../api/subAgentDispatch');
  const { resolveSubAgentProfile } = await import('../api/subAgentProfiles');
  const sessionId = 'visual-tabs';
  const visual = { ...options, sessionId, model: 'test-vision', allowedTools: ['web_view', 'dispatch_subagents', 'read_file'] };
  const byTab = new Map<string, string>();
  const urls = ['a', 'b', 'c', 'd'].map(id => `https://${id}.example.org/`);
  const png = (url: string) => 'iVBORw0KGgo' + urls.indexOf(url);
  let serial = 0;
  const tabs = {
    create: () => {
      const id = 'agent-test-' + ++serial;
      byTab.set(id, '');
      return id;
    },
    has: (id: string) => byTab.has(id),
    close: (id: string) => { byTab.delete(id); },
    working: () => {},
  };
  let active = 0;
  let peak = 0;
  const revoke = authorizeWebView(sessionId, {
    visible: () => true, tabs, localOrigin: 'http://localhost:4071',
    navigate: async (_action, url, tabId) => {
      if (!tabId || !url || !tabs.has(tabId)) return false;
      byTab.set(tabId, url);
      return true;
    },
    snapshot: async tabId => ({ ...emptyBrowserSnapshot(tabId), phase: 'ready', visible: false, url: byTab.get(tabId!)! }),
    capture: async ({ url }) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 25));
      active--;
      return { url, imageBase64: png(url), width: 320, height: 480 };
    },
  });
  const navigate = (url: string) => ({ name: 'web_view', arguments: { action: 'navigate', url } });
  const originalFetch = globalThis.fetch;
  try {
    const parent = { ...visual, webDelegation: () => true };
    const research = resolveSubAgentProfile('research');
    const child = restrictSubAgentOptions(parent, false, research);
    assert.ok(child.webActor && child.allowedTools?.includes('web_view'));
    assert.notEqual(child.webActor, restrictSubAgentOptions(parent).webActor);
    assert.throws(() => parseSubAgentTasks([{ id: 'a', title: 'a', instruction: '查 A', webActor: 'fake' }], 'D:/fixture/Chats'));
    for (const guarded of [restrictSubAgentOptions(parent, true), restrictSubAgentOptions(child),
      restrictSubAgentOptions(parent, false, resolveSubAgentProfile('review')),
      ...[{ hostReadOnly: true }, { mode: 'plan' as const }, { interactionMode: 'chat' as const }, { model: 'text-only' },
        { webDelegation: () => false }, { allowedTools: ['read_file'] }].map(overrides => restrictSubAgentOptions({ ...parent, ...overrides }))]) {
      assert.equal(guarded.webActor, undefined);
      assert.ok(!guarded.allowedTools?.includes('web_view'));
    }
    reset();
    replies = [[{ name: 'web_view', arguments: { action: 'compare', urls: urls.slice(0, 2) } },
      navigate(urls[2]), navigate(urls[3])], [{ name: 'read_file', arguments: { path: 'README.md' } }], '对比完成'];
    const outputs: unknown[] = [];
    const result = await runAgent('对比多个网页', { ...visual, onToolCall: (_call, outcome) => outputs.push(outcome) });
    assert.match(JSON.stringify(requestBodies[0]), /localhost:4071/);
    const second = JSON.stringify(requestBodies[1]);
    assert.ok(peak >= 2, '批量对比应并发加载独立标签');
    assert.equal(second.split('data:image/png;base64,').length - 1, 3);
    assert.ok(!second.includes(png(urls[0])));
    let position = -1;
    for (const url of urls.slice(1)) {
      const hostPosition = second.indexOf(new URL(url).host, position + 1);
      const next = second.indexOf(png(url));
      assert.ok(hostPosition > position && next > hostPosition, '截图按工具顺序附带来源');
      position = next;
    }
    assert.doesNotMatch(JSON.stringify([requestBodies[2], outputs, result]), /iVBORw0KGgo/);
    const observation = createWebObservations();
    const grant = webViewGrant(sessionId)!;
    const [tabId] = byTab.keys();
    const frame = () => ({ success: true, images: [png(urls[0])], result: { frames: [{ tabId, host: 'a.example.org' }] } });
    observation.capture(frame(), grant);
    const prepared = observation.take(grant);
    assert.equal(prepared.messages.length, 1);
    assert.equal(observation.take(grant).messages.length, 0, '截图只在下一轮使用');
    observation.capture(frame(), grant);
    tabs.close(tabId);
    assert.equal(observation.take(grant).messages.length, 0);
    assert.throws(prepared.assertCurrent, /标签已关闭/);

    reset();
    replies = [[navigate(urls[0])], '已停止查看'];
    await runAgent('关闭标签后不得发送截图', { ...visual, onModelRequest: () => {
      if (requestBodies.length === 1) tabs.close('agent-test-' + serial);
    } });
    assert.equal(requestBodies.length, 2, '请求组装前关闭单个标签不应导致整个任务中断');
    assert.doesNotMatch(JSON.stringify(requestBodies), /iVBORw0KGgo/);
    reset();
    peak = 0;
    let submitted = false;
    const returned: string[] = [];
    const tasks = ['one', 'two'].map(id => ({ id, title: id, instruction: '研究站点-' + id, profile: 'research' }));
    globalThis.fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body));
      const messages = JSON.stringify(body.messages);
      if (messages.includes('你是受限子Agent')) {
        assert.doesNotMatch(JSON.stringify(body), /localhost:4071/);
        const index = messages.includes('研究站点-one') ? 0 : 1;
        if (!body.messages.some((item: { role: string }) => item.role === 'tool')) replies.push([navigate(urls[index])]);
        else {
          returned[index] = messages;
          replies.push('已查看 ' + urls[index]);
        }
      } else {
        assert.doesNotMatch(messages, /iVBORw0KGgo/);
        replies.push(submitted ? '调研完成' : [{ name: 'dispatch_subagents', arguments: { tasks } }]);
        submitted = true;
      }
      return originalFetch(input, init);
    };
    const outcome = await runAgent('并行调研两个站点', visual);
    assert.equal(peak, 2, '只读调研应使用两个独立的浏览身份');
    assert.equal(returned.length, 2);
    for (const index of [0, 1]) {
      assert.ok(returned[index].includes(png(urls[index])));
      assert.ok(!returned[index].includes(png(urls[1 - index])));
    }
    assert.equal(outcome.successfulToolCalls, 1);
    assert.doesNotMatch(JSON.stringify(outcome), /iVBORw0KGgo/);
  } finally {
    globalThis.fetch = originalFetch;
    revoke();
    reset();
  }
}

const { persistentStorage } = await import('../api/persistentKv');
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ personalization: {
  enabled: true, name: '小幽', address: '极客', frequency: 'quiet', style: 'mentor', dialect: 'sichuan', customPrompt: '先说明结论',
} }));
replies = ['独立合成回复'];
await runAgent('解释一个概念', { ...options, interactionMode: 'chat' });
assert.match(JSON.stringify(requestBodies[0]), /耐心的导师/);
assert.match(JSON.stringify(requestBodies[0]), /没有本机文件、命令、网络工具或子 Agent 权限/);
assert(!nativeCalls.some(call => ['write_file', 'exec_command'].includes(call.command)), '个性化不改变纯对话工具边界');
persistentStorage.removeItem('codeghost.prefs.v1');
reset();

for (const mode of ['plan', 'autoedit', 'fullauto'] as const) {
  assert.equal(needsApproval('read_file', mode), false);
  assert.equal(needsApproval('write_file', mode), mode !== 'fullauto');
  assert.equal(needsApproval('exec_command', mode), mode !== 'fullauto');
  assert.equal(needsApproval('delete_file', mode), mode !== 'fullauto');
  assert.equal(needsApproval('write_knowledge', mode), true);
  assert.equal(toolExecutionMode(mode, true), 'autoedit');
  assert.equal(toolExecutionMode(mode, false), mode);
}
assert(withinTaskWorkspace('src/../a.ts', 'D:/fixture/Chats'));
assert(!withinTaskWorkspace('../outside/a.ts', 'D:/fixture/Chats'));
assert(!withinTaskWorkspace('D:/fixture/Chats-other/a.ts', 'D:/fixture/Chats'));

for (const mode of ['autoedit', 'fullauto'] as const) {
  reset();
  let approvals = 0;
  replies = [command('run'), '命令已执行完成'];
  await runAgent('执行已授权的本地命令', { ...options, mode,
    onApprovalRequest: async () => { approvals++; return 'approve'; } });
  assert.equal(approvals, mode === 'fullauto' ? 0 : 1);
  const call = nativeCalls.find(call => call.command === 'exec_command');
  assert.equal(call?.args.executionMode, mode);
  assert.equal(call?.args.cwd, 'D:/outside');
}

reset();
replies = [[{ name: 'write_file', arguments: { path: 'D:/outside/result.txt', content: 'fixture' } }], '文件已写入'];
await runAgent('写入获准的外部文件', options);
assert.equal(nativeCalls.find(call => call.command === 'write_file')?.args.executionMode, 'fullauto');
assert(!nativeCalls.some(call => call.command === 'checkpoint_capture'));
assert.match(JSON.stringify(requestBodies[0]), /资源范围|项目范围时保持项目边界/);
assert.doesNotMatch(JSON.stringify(requestBodies[0]), /不受普通对话默认目录或命令沙箱限制/);

reset();
let asked = 0;
replies = [command('one'), command('two'), '命令已执行'];
await runAgent('执行两个获准命令', { ...options, permissionPolicy: { version: 1, deny: [], allow: [], ask: [{ tool: 'exec_command' }] },
  onApprovalRequest: async () => { asked++; return 'approve-all'; } });
assert.equal(asked, 2, '显式 ask 不得被全部放行覆盖');
assert.equal(nativeCalls.filter(call => call.command === 'exec_command').length, 2);

reset();
replies = [command('denied'), '该命令已被禁止'];
await runAgent('执行命令', { ...options, permissionPolicy: { version: 1, deny: [{ tool: 'exec_command' }], allow: [], ask: [] } });
assert(!nativeCalls.some(call => call.command === 'exec_command'));

reset();
replies = [command('rejected'), '用户已取消执行'];
await runAgent('执行命令', { ...options, permissionPolicy: { version: 1, deny: [], allow: [], ask: [{ tool: 'exec_command' }] },
  onApprovalRequest: async () => 'reject' });
assert(!nativeCalls.some(call => call.command === 'exec_command'));

for (const decision of ['reject', 'timeout'] as const) {
  reset();
  const markdown = '# 暂停前已形成的回复\n\n```ts\nconst keep = 1;\n```\n\n|项|结果|\n|---|---|\n|读取|完成|';
  replies = [[{ name: 'read_file', arguments: { path: 'readme.txt' } }], { text: markdown, tools: [
    { name: 'exec_command', arguments: { cmd: 'fixture', args: ['requires-approval'] } },
    { name: 'write_file', arguments: { path: 'must-not-write.txt', content: 'forbidden-after-stop' } },
    { name: 'read_file', arguments: { path: 'must-not-read-after-stop.txt' } },
  ] }];
  let prompts = 0;
  const stopped = await runAgent('读取说明并执行已授权任务', { ...options, mode: 'autoedit',
    onApprovalRequest: async () => { prompts++; return decision; } });
  assert.equal(prompts, 1); assert.equal(requestBodies.length, 2);
  assert.equal(nativeCalls.filter(call => call.command === 'read_file').length, 1);
  assert(!nativeCalls.some(call => ['exec_command', 'write_file'].includes(call.command)), '拒绝或超时后不执行同批剩余工具');
  assert.ok(stopped.text.includes(markdown), '中断交付保留原始Markdown');
  assert.match(stopped.text, /已确认成功 1 项/);
  assert.match(stopped.text, decision === 'timeout' ? /等待操作确认已超时/ : /你拒绝了/);
  if (decision === 'timeout') assert.doesNotMatch(stopped.text, /你拒绝|用户拒绝|按你的决定/);
}

reset();
replies = [[{ name: 'read_file', arguments: { path: 'readme.txt' } }], '只读调研完成'];
await runAgent('只读调研', { ...options, readOnlySubAgent: true, allowedTools: ['read_file'] });
assert.equal(nativeCalls.find(call => call.command === 'read_file')?.args.executionMode, 'autoedit');
for (const sandboxed of [true, false, undefined, 'false']) {
  const restored = restoreCommandEvidence({ command: 'fixture', cwd: 'D:/fixture', sandboxed });
  assert.equal(restored?.sandboxed, typeof sandboxed === 'boolean' ? sandboxed : undefined);
}
console.log('PASS: real Agent loop mode snapshots, approval matrix, external paths, explicit ask/deny/reject, restricted children and historical evidence');
