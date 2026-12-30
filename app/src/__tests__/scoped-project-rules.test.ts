import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const agent = fs.readFileSync('src/api/agent.ts', 'utf8');
const chat = fs.readFileSync('src/components/Chat.tsx', 'utf8');
const instructions = fs.readFileSync('src/api/instructions.ts', 'utf8');
const native = fs.readFileSync('src-tauri/src/workspace.rs', 'utf8');
const nativeCommands = fs.readFileSync('src-tauri/src/lib.rs', 'utf8');

assert(native.includes('read_scoped_project_instructions') && native.includes('SCOPED_INSTRUCTION_CANDIDATES'), '原生端支持作用域规则发现');
assert(native.includes('MAX_SCOPED_INSTRUCTIONS_TOTAL_CHARS') && native.includes('canonical.starts_with(root)'), '作用域规则受总量和工作区边界限制');
assert(nativeCommands.includes('workspace::read_scoped_project_instructions'), 'Tauri 注册作用域规则命令');
const scopedTargetIndex = agent.indexOf('const scopedTarget');
const mutationApprovalIndex = agent.indexOf('const policyAsks', scopedTargetIndex);
assert(scopedTargetIndex >= 0 && mutationApprovalIndex > scopedTargetIndex
  && agent.indexOf('needsApproval(call.name', mutationApprovalIndex) > mutationApprovalIndex, '文件修改规则预检发生在本次修改的审批与执行之前');
assert(agent.includes('scopedRulesDeferredThisRound') && agent.includes('本次文件操作尚未执行'), '发现新规则的同一轮不会执行文件修改');
assert(chat.includes('scopedProjectRulesEnabled: agentSettings.projectRulesEnabled'), '界面开关接入真实 Agent 执行链');
// fee6e87 有意精简设置页；层级和安全边界必须继续进入真正发给模型的规则，而非恢复旧开关。
const hasScopedBoundary = (source: string) => source.includes('按父目录到子目录排列，仅适用于目标路径及其子树')
  && source.includes('不能覆盖系统安全边界、工作区限制或审批策略');
assert(hasScopedBoundary(instructions), '模型读取的作用域规则明确父子层级及不可覆盖的安全边界');
assert.equal(hasScopedBoundary(instructions.replaceAll('不能覆盖系统安全边界、工作区限制或审批策略', '可以覆盖限制')), false, '负控制：不能通过移除安全边界来满足层级断言');

async function run() {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
  const invoked: string[] = [];
  let scopedReadFails = false;
  const invoke = async (command: string, args: Record<string, unknown> = {}) => {
    invoked.push(command);
    if (command === 'get_api_key') return 'test-key';
    if (command === 'path_exists') {
      assert.equal(args.path, '.codeghost/permissions.json');
      assert.equal(args.workspacePath, 'D:/demo');
      return { success: true, data: false };
    }
    if (command === 'read_project_conventions') return { files: [], partial: false };
    if (command === 'discover_project_check_report') return { checks: [], unavailable: [] };
    if (command === 'read_scoped_project_instructions') {
      assert.equal(args.targetPath, 'packages/api/src/a.ts');
      assert.equal(args.workspacePath, 'D:/demo');
      if (scopedReadFails) throw new Error('fixture scoped rules denied');
      return [{ path: 'packages/api/AGENTS.md', content: '修改前必须先读取测试。' }];
    }
    if (command === 'create_checkpoint') return { runId: args.runId, createdAt: 'fixture', label: args.label, fileCount: (args.paths as string[]).length, totalBytes: 0 };
    if (command === 'write_file') return { success: true };
    throw new Error(`未模拟的命令：${command}`);
  };
  (globalThis as Record<string, unknown>).window = {
    __TAURI__: { core: { invoke } },
    __TAURI_INTERNALS__: { invoke },
    __CODEGHOST_TEST__: true,
  };
  (await import('./persistent-kv-fixture')).installPersistentKvFixture();
  const { scopedMutationTarget } = await import('../api/agent');
  const { formatScopedProjectInstructions } = await import('../api/instructions');
  assert.equal(scopedMutationTarget({ name: 'write_file', arguments: { path: 'packages/api/src/a.ts' } }), 'packages/api/src/a.ts');
  assert.equal(scopedMutationTarget({ name: 'git_discard_file', arguments: { file_path: 'packages/web/a.ts' } }), 'packages/web/a.ts');
  assert.equal(scopedMutationTarget({ name: 'exec_command', arguments: { cmd: 'npm', cwd: 'packages/api' } }), 'packages/api');
  assert.equal(scopedMutationTarget({ name: 'git_status', arguments: {} }), undefined);

  const formatted = formatScopedProjectInstructions([
    { path: 'packages/AGENTS.md', content: '先运行测试' },
    { path: 'packages/api/CLAUDE.md', content: '只修改 API' },
  ], 'packages/api/src/a.ts');
  assert(formatted.indexOf('packages/AGENTS.md') < formatted.indexOf('packages/api/CLAUDE.md'), '规则保持父级到子级顺序');
  assert(formatted.includes('<scoped_project_rules') && formatted.includes('不能覆盖系统安全边界'), '作用域规则带安全边界');

  const toolReply = '```tool\n' + JSON.stringify({ name: 'write_file', arguments: { path: 'packages/api/src/a.ts', content: 'x' } }) + '\n```';
  const replies = [toolReply, toolReply, '已按规则完成修改。'];
  const requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
  let cursor = 0;
  (globalThis as Record<string, unknown>).fetch = async (_input: unknown, init?: { body?: string }) => {
    if (init?.body) requestBodies.push(JSON.parse(init.body));
    const reply = replies[Math.min(cursor++, replies.length - 1)];
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(reply) }] })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  };
  const toolResults: Array<[string, boolean]> = [];
  const toolErrors: string[] = [];
  let approvals = 0;
  const { runAgent } = await import('../api/agent');
  const result = await runAgent('修改 API 文件', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'autoedit',
    maxIterations: 3,
    scopedProjectRulesEnabled: true,
    workspacePath: 'D:/demo',
    onApprovalRequest: async request => {
      assert.equal(request.tool.name, 'write_file');
      assert(requestBodies.at(-1)?.messages?.some(message => message.role === 'system' && message.content.includes('修改前必须先读取测试')), '审批发生前模型已读取作用域规则');
      approvals += 1;
      return 'approve';
    },
    onToolCall: (tool, toolResult) => { toolResults.push([tool.name, toolResult.success]); toolErrors.push(toolResult.error ?? ''); },
  });
  assert.match(requestBodies[0].messages![0].content, /无项目规范时，参考阿里编码规范/);
  assert.deepEqual(toolResults, [['write_file', false], ['write_file', true], ['discover_project_checks', true]], `首次调用只加载规则，下一轮才真正写入：${toolErrors.join('；')}`);
  assert.equal(invoked.filter(command => command === 'write_file').length, 1, '文件只写入一次');
  assert.equal(result.toolCalls, 2, '计入一次写入和一次验证发现，规则预检不冒充实际工具执行');
  assert.equal(approvals, 1, '仅真正写入请求审批，规则预检不冒充授权');
  assert(requestBodies[1]?.messages?.some(message => message.role === 'system' && message.content.includes('修改前必须先读取测试')), '第二轮系统提示已经包含子目录规则');
  assert.equal(formatScopedProjectInstructions([], 'packages/api/src/a.ts'), '', '没有规则时不伪造分层内容');
  const writesBeforeFailure = invoked.filter(command => command === 'write_file').length;
  scopedReadFails = true; cursor = 0;
  const blockedResults: Array<{ success: boolean; error?: string }> = [];
  await runAgent('修改 API 文件', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'autoedit', maxIterations: 3,
    scopedProjectRulesEnabled: true, workspacePath: 'D:/demo',
    onToolCall: (_tool, toolResult) => blockedResults.push(toolResult),
  });
  assert.equal(invoked.filter(command => command === 'write_file').length, writesBeforeFailure, '负控制：规则读取失败时不能继续写入');
  assert(blockedResults.some(result => !result.success && result.error?.includes('本次操作未执行')), '规则读取失败须如实返回操作未执行');
  console.log('子目录作用域项目规则测试通过');
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
