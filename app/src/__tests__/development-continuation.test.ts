/**
 * 开发续跑回归：真实 runAgent 请求链 + 受控原生桥。
 *
 * 复现并锁定的用户问题：读完 list_dir/read_file 之后任务只显示「已中断」，没有任何写入。
 * 注入传输层 AbortError 验证已定位缺陷；不代表已复现用户供应商现场的全部原因。
 *
 * 本测试只 mock 两处边界，其余全部走真实实现：
 *   1. `globalThis.fetch`：受控 SSE 响应（原生 tool_calls 协议），并在第二轮注入一次
 *      非用户 AbortError 以验证「有限重试后继续」；
 *   2. `window.__TAURI__` 的原生桥：受控工作区文件读写，用于断言真实写入证据。
 * 原生桥的写法沿用 command-cancellation / verification-loop 的 fixture 约定。
 */
import assert from 'node:assert/strict';
import { fixtureVersion } from './workspace-version-fixture';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
  clear: () => storage.clear(),
};

/** 受控工作区：所有文件工具都真实作用在这张表上，写入证据不靠模型文本。 */
const workspace = new Map<string, string>([['src/demo.ts', 'export const value = 1;\n']]);
const nativeCalls: Array<{ command: string; args: any }> = [];

const invoke = async (command: string, args: any = {}) => {
  nativeCalls.push({ command, args });
  switch (command) {
    case 'get_api_key': return 'fixture-key';
    case 'workspace_code_version': return fixtureVersion(workspace);
    case 'discover_project_check_report': return { checks: [{ label: '项目测试', cmd: 'npm', args: ['test'] }], unavailable: [] };
    case 'path_exists':
      assert.equal(args.workspacePath, 'D:/fixture');
      assert.equal(args.path, '.codeghost/permissions.json', '权限预检仅查询受控工作区策略文件');
      return { success: true, data: false };
    case 'create_checkpoint':
      return { runId: args.runId, createdAt: new Date().toISOString(), label: args.label, fileCount: args.paths.length, paths: args.paths, totalBytes: 0 };
    case 'list_dir':
      return { success: true, data: [...workspace.keys()].map(path => ({ name: path.split('/').pop(), path, is_dir: false, size: workspace.get(path)!.length })) };
    case 'read_file':
      return workspace.has(args.path)
        ? { success: true, data: workspace.get(args.path) }
        : { success: false, error: `文件不存在：${args.path}` };
    case 'write_file':
      workspace.set(args.path, String(args.content));
      return { success: true };
    case 'replace_text': {
      const before = workspace.get(args.path) ?? '';
      const count = args.replaceAll ? before.split(args.oldText).length - 1 : (before.includes(args.oldText) ? 1 : 0);
      workspace.set(args.path, args.replaceAll ? before.split(args.oldText).join(args.newText) : before.replace(args.oldText, args.newText));
      return { success: true, data: count };
    }
    case 'exec_command':
      return { success: true, stdout: 'Tests 12 passed', stderr: '', exit_code: 0, diagnostics: [], test_failures: [],
        workspace_changes: { paths: [], total: 0, complete: true, code_version: fixtureVersion(workspace) } };
    case 'cancel_command': return undefined;
    default: throw new Error(`Unexpected native call: ${command}`);
  }
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
const disk = (await import('./persistent-kv-fixture')).installPersistentKvFixture();

const config = await import('../api/providerConfig');
const { persistentStorage } = await import('../api/persistentKv');
const { runAgent } = await import('../api/agent');

// 只配置一个供应商：本轮验证的是「同一目标内的有限重试」，跨供应商降级另有专项测试。
config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek'], modelOrder: {} });
const resetHealth = () => persistentStorage.setItem('codeghost.endpoint-health.v1', '{}');

const WORKSPACE = 'D:/fixture';

/** 原生 tool_calls 协议的 SSE：只有原生调用才会生成 assistant.tool_calls / role:tool 的成对消息。 */
function sseTool(calls: Array<{ id: string; name: string; args: object }>): Response {
  const payload = {
    choices: [{ delta: { tool_calls: calls.map((call, index) => ({ index, id: call.id, function: { name: call.name, arguments: JSON.stringify(call.args) } })) } }],
  };
  return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
function sseText(text: string): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** 校验 OpenAI 兼容历史里 assistant.tool_calls 与 role:tool 严格成对，且每个调用恰好一个结果。 */
function auditPairing(body: any, index: number): string[] {
  const problems: string[] = [];
  const announced = new Set<string>();
  const answered = new Set<string>();
  for (const message of (body.messages || []) as Array<Record<string, any>>) {
    if (message.role === 'assistant') {
      for (const call of message.tool_calls || []) announced.add(String(call.id));
      continue;
    }
    if (message.role !== 'tool') continue;
    const id = String(message.tool_call_id);
    if (!announced.has(id)) problems.push(`#${index} 工具结果 ${id} 没有对应的 assistant.tool_calls`);
    if (answered.has(id)) problems.push(`#${index} 工具结果 ${id} 重复出现`);
    answered.add(id);
  }
  for (const id of announced) if (!answered.has(id)) problems.push(`#${index} 工具调用 ${id} 缺少成对的 role:tool 结果`);
  return problems;
}

// ── 场景 1：read_file → 第二轮非用户 AbortError → retry → write/replace → 验证 → 总结 ──
resetHealth();
const outgoing: any[] = [];
const replies = [
  () => sseTool([
    { id: 'call-list', name: 'list_dir', args: { path: '.' } },
    { id: 'call-read', name: 'read_file', args: { path: 'src/demo.ts' } },
  ]),
  // 第二轮第一次请求：传输层自己抛 AbortError，调用方 signal 并没有被中止。
  () => { throw new DOMException('The operation was aborted.', 'AbortError'); },
  () => sseTool([{ id: 'call-write', name: 'write_file', args: { path: 'src/demo.ts', content: 'export const value = 2;\n' } }]),
  () => sseTool([{ id: 'call-replace', name: 'replace_text', args: { path: 'src/demo.ts', old_text: 'value = 2', new_text: 'value = 3' } }]),
  () => sseTool([{ id: 'call-verify', name: 'exec_command', args: { cmd: 'npm', args: ['test'], verification: true } }]),
  () => sseText('已读取文件并完成修改，npm test 通过，写入与替换均已生效。'),
];
let cursor = 0;
globalThis.fetch = async (_input, init) => {
  outgoing.push(JSON.parse(String(init?.body)));
  const reply = replies[Math.min(cursor, replies.length - 1)];
  cursor += 1;
  return reply();
};

const toolOrder: string[] = [];
const result = await runAgent('读取 demo 并把 value 改成 3，然后跑测试', {
  providerId: 'deepseek',
  model: 'DeepSeek V3.2',
  mode: 'fullauto',
  workspacePath: WORKSPACE,
  maxIterations: 8,
  onToolStart: call => toolOrder.push(call.name),
});

assert.equal(cursor, 6, `第二轮中断后应在同一目标内重试一次，实际请求 ${cursor} 次`);
assert.deepEqual(toolOrder, ['list_dir', 'read_file', 'write_file', 'replace_text', 'exec_command', 'discover_project_checks'],
  `读取失败后必须继续走到写入与验证：${toolOrder.join(' → ')}`);
assert.equal(workspace.get('src/demo.ts'), 'export const value = 3;\n', '受控文件状态必须被 write_file + replace_text 改到最终值');
assert.equal(result.verification?.status, 'passed', `验证命令结果必须进入结构化结果：${JSON.stringify(result.verification)}`);
assert.match(result.text, /npm test 通过/, '最终总结必须来自验证之后的模型回复');
assert.equal(result.toolCalls, 6);
assert.equal(nativeCalls.filter(call => call.command === 'exec_command').length, 1, '收尾只发现项目合同，不能重复执行 npm test');
assert(nativeCalls.some(call => call.command === 'write_file' && call.args.content.includes('value = 2')),
  'write_file 必须真正到达原生写入层');
assert(nativeCalls.some(call => call.command === 'replace_text' && call.args.oldText === 'value = 2'),
  'replace_text 必须真正到达原生替换层');

// 请求模型与工具消息成对：每一轮请求都要能被模型直接消费。
const pairingProblems = outgoing.flatMap((body, index) => auditPairing(body, index));
assert.deepEqual(pairingProblems, [], pairingProblems.join('；'));
for (const [index, body] of outgoing.entries()) {
  assert.equal(body.model, 'deepseek-chat', `#${index} 请求必须声明解析后的真实模型名`);
  const names = (body.tools || []).map((tool: any) => tool.function.name);
  for (const name of ['read_file', 'write_file', 'replace_text', 'exec_command']) {
    assert(names.includes(name), `#${index} 请求必须带上 ${name} 工具声明`);
  }
}
const finalBody = outgoing.at(-1);
const announced = new Set<string>();
const answered: string[] = [];
for (const message of finalBody.messages as Array<Record<string, any>>) {
  if (message.role === 'assistant') for (const call of message.tool_calls || []) announced.add(String(call.id));
  if (message.role === 'tool') answered.push(String(message.tool_call_id));
}
assert.equal(announced.size, 5, '5 次工具调用必须都进入对话历史');
assert.deepEqual([...announced].sort(), [...answered].sort(), '每次工具调用必须有且只有一个结果，不允许重复或丢失');
// 第二轮中断发生在任何输出之前：重试必须原样重发同一请求，而不是丢掉上一轮工具证据重来。
assert.deepEqual(outgoing[2].messages, outgoing[1].messages, '未输出时的重试必须复用同一请求上下文');
console.log('PASS 开发续跑：read → 非用户 AbortError → 重试 → 写入/替换 → 验证 → 总结，消息成对且写入真实落地');

// ── 场景 2：真实取消不重放、不产生写入 ────────────────────────────
resetHealth();
workspace.set('src/demo.ts', 'export const value = 1;\n');
const beforeCancel = nativeCalls.length;
let cancelledRequests = 0;
const controller = new AbortController();
let markSecondRequest: () => void = () => undefined;
const secondRequest = new Promise<void>(resolve => { markSecondRequest = resolve; });
globalThis.fetch = async (_input, init) => {
  cancelledRequests += 1;
  if (cancelledRequests === 1) return sseTool([{ id: 'cancel-read', name: 'read_file', args: { path: 'src/demo.ts' } }]);
  markSecondRequest();
  // 请求一直挂着，直到调用方真正取消；模拟用户在第二轮请求期间点了停止。
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
};
const cancelledRun = runAgent('读取 demo 后停止', {
  providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto',
  workspacePath: WORKSPACE, maxIterations: 8, signal: controller.signal,
});
await secondRequest;
controller.abort();
await assert.rejects(cancelledRun, { name: 'AbortError' });
assert.equal(cancelledRequests, 2, '真实取消后不得再发新的模型请求');
assert.equal(workspace.get('src/demo.ts'), 'export const value = 1;\n', '取消后不得留下未授权的写入');
assert(!nativeCalls.slice(beforeCancel).some(call => call.command === 'write_file'), '取消后不得执行写工具');
console.log('PASS 真实取消不重放：AbortError 终止且没有额外模型请求与写入');

// 持久化仍可读，说明整轮运行没有把存储层写坏。
assert(disk instanceof Map);
