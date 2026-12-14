import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { shellCall, shellServer, shellWorkspace, shellResponse } from './shell-recovery-fixture';
import type { ToolCall } from '../api/tools';
import type { AgentOptions } from '../api/agentTypes';
import { markStopUnconfirmed } from '../api/executionFailure';

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
const executions: any[] = [], queries: any[] = [], bodies: any[] = [];
let failCommand = false;
let refusedBeforeStart = false;
let lastOperation = { operationId: '', argumentsDigest: '' };
const invoke = async (command: string, args: any = {}) => {
  if (command === 'get_api_key') return 'synthetic-key';
  if (command === 'workspace_code_version') return { fingerprint: 'a'.repeat(64), files: 1, capturedAt: 1, scope: 'non-ignored-workspace' };
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'checkpoint_capture' || command === 'cancel_command') return null;
  if (command === 'mcp_connect') return { server_id: args.request.server_id, name: 'Synthetic shell status', connected: true, pid: 0, tools: [] };
  if (command === 'mcp_call_tool') { queries.push(args); assert.equal(args.toolName, 'deployment_status'); return shellResponse(lastOperation); }
  if (command === 'exec_command') {
    if (refusedBeforeStart) return { not_started: true, error: '已阻止启动命令：执行环境已变化，请重新确认' };
    executions.push(args);
    lastOperation = { operationId: args.env?.CODEGHOST_OPERATION_ID, argumentsDigest: args.env?.CODEGHOST_ARGUMENTS_DIGEST };
    if (failCommand) throw new Error('network timeout after synthetic shell publication');
    return { success: true, exit_code: 0, stdout: 'synthetic success', stderr: '', workspace_changes: { paths: [], total: 0, complete: true } };
  }
  throw new Error('Unexpected fixture command: ' + command);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
installPersistentKvFixture();
let replies: Array<string | ToolCall[]> = [];
globalThis.fetch = async (_input, init) => {
  bodies.push(JSON.parse(String(init?.body)));
  const reply = replies.shift() ?? '当前结果已说明';
  const delta = typeof reply === 'string' ? { content: reply } : { tool_calls: reply.map((call, index) => ({ index, id: 'call_' + bodies.length + '_' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { getAgentSettings } = await import('../api/agentSettings');
const { persistentStorage } = await import('../api/persistentKv');
const { createContinuationTracker } = await import('../api/continuationState');
const { operationJournal } = await import('../api/externalOperations');
const { connectMcpServer } = await import('../api/mcp');
const { projectTaskCompletion } = await import('../api/taskOutcome');
const settings = getAgentSettings(), server = shellServer();
const configure = () => persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ ...settings, mcpServers: [server] }));
const options: AgentOptions = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 3,
  autoVerifyAfterEdits: false, workspacePath: shellWorkspace, permissionPolicy: { version: 1, deny: [], ask: [], allow: [] } };
test('恢复 Git 推送需要当前任务同时允许原工具和只读命令', async () => {
  configure();
  for (const allowedTools of [['git_push'], ['exec_command'], ['git_push', 'exec_command']]) {
    const sessionId = 'recover-' + allowedTools.join('-');
    const journal = operationJournal(sessionId, shellWorkspace)!;
    await journal.begin({ name: 'git_push', arguments: { repo_path: shellWorkspace } }, {
      repository: 'a'.repeat(64), repoPath: shellWorkspace, remote: 'origin', remoteDigest: 'b'.repeat(64),
      ref: 'refs/heads/main', commit: 'c'.repeat(40),
    });
    executions.length = 0;
    replies = ['等待核对'];
    await runAgent('继续', { ...options, sessionId, allowedTools });
    assert.equal(executions.length > 0, allowedTools.length === 2);
    assert(executions.every(item => item.cmd === 'git' && item.args.includes('rev-parse')));
    assert.equal((await journal.pending()).length, 1);
  }
});
test('本地 MCP 调用绑定审批前参数，拒绝和改参不发送，凭据不进入模型消息', async () => {
  configure();
  await connectMcpServer(server);
  for (const action of ['reject', 'change', 'approve']) {
    queries.length = 0;
    bodies.length = 0;
    const call = { name: 'mcp_call_tool', arguments: { server_id: server.id, tool_name: 'deployment_status',
      arguments: { id: 'original' }, ticket: 'a'.repeat(64) } };
    replies = [[call], '已核对'];
    let asked = 0;
    await runAgent('查询合成状态', { ...options, sessionId: 'mcp-intent-' + action,
      permissionPolicy: { version: 1, allow: [], deny: [], ask: [{ tool: 'mcp_call_tool' }] },
      onApprovalRequest: async request => {
        asked++;
        if (action === 'change') request.tool.arguments.arguments.id = 'changed';
        return action === 'reject' ? 'reject' : 'approve';
      } });
    assert.equal(asked, 1);
    assert.equal(queries.length, action === 'approve' ? 1 : 0);
    if (action === 'approve') {
      assert.equal(queries[0].arguments.id, 'original');
      assert.match(queries[0].ticket, /^[a-f0-9]{64}$/);
      assert.notEqual(queries[0].ticket, call.arguments.ticket);
      assert(!JSON.stringify(bodies).includes(queries[0].ticket));
    }
  }
});
test('完全控制和全部放行仍不能绕过已配置发布的逐次审批', async () => {
  configure(); executions.length = 0; replies = [[shellCall]]; let asked = 0;
  const result = await runAgent('执行已配置的合成发布', { ...options, sessionId: 'shell-approval-reject', onApprovalRequest: async request => {
    asked++; assert.equal(request.mandatory, true); assert.equal(request.forcePrompt, true); return 'approve-all';
  } });
  assert.equal(asked, 1); assert.equal(executions.length, 0); assert.equal(result.rejectedCalls, 1);
});
test('真实工具通道只接收宿主生成的两个非秘密环境字段', async () => {
  configure(); executions.length = 0; replies = [[shellCall], '发布命令已返回'];
  await runAgent('执行已配置的合成发布', { ...options, sessionId: 'shell-approval-ok', onApprovalRequest: async () => 'approve' });
  assert.equal(executions.length, 1);
  assert.deepEqual(Object.keys(executions[0].env).sort(), ['CODEGHOST_ARGUMENTS_DIGEST', 'CODEGHOST_OPERATION_ID']);
  assert.match(executions[0].env.CODEGHOST_OPERATION_ID, /^[a-f0-9-]{36}$/);
  assert.deepEqual(executions[0].args, shellCall.arguments.args);
  assert.equal(executions[0].cmd, shellCall.arguments.cmd);
});
test('普通Shell审批前固定参数，显示环境与目录，模型不能替换凭据，回执不泄露凭据', async () => {
  configure();
  for (const change of [false, true]) {
    executions.length = 0; bodies.length = 0;
    const forged = 'f'.repeat(64);
    replies = [[{ name: 'exec_command', arguments: { cmd: 'node', args: ['plain.mjs'], commandTicket: forged } }], '已处理'];
    let shown = '';
    await runAgent('执行普通命令', { ...options, sessionId: 'plain-' + change,
      permissionPolicy: { version: 1, allow: [], deny: [], ask: [{ tool: 'exec_command' }] },
      onApprovalRequest: async request => {
        shown = request.summary;
        if (change) request.tool.arguments.args = ['changed.mjs'];
        return 'approve';
      },
    });
    assert.match(shown, /测试宿主/);
    assert.match(shown, /目录权限、网络、凭据和进程限制均未核实/);
    assert(shown.includes(shellWorkspace));
    assert.equal(executions.length, change ? 0 : 1);
    if (change) assert.match(JSON.stringify(bodies), /APPROVAL_ARGUMENTS_CHANGED/);
    else {
      const ticket = executions[0].commandTicket;
      assert.match(ticket, /^[0-9a-f]{64}$/);
      assert.notEqual(ticket, forged);
      assert(!JSON.stringify(bodies).includes(ticket));
      assert(!shown.includes(ticket));
    }
  }
});
test('原生明确未启动时关闭写前记录，不生成外部核对债务或成功证据', async () => {
  configure(); executions.length = 0; queries.length = 0; bodies.length = 0;
  const sessionId = 'shell-refused-before-start';
  refusedBeforeStart = true;
  try {
    replies = [[shellCall, { name: 'exec_command', arguments: { cmd: 'node', args: ['later.mjs'] } }], '没有启动'];
    const result = await runAgent('执行合成发布', { ...options, sessionId, onApprovalRequest: async () => 'approve' });
    assert.match(result.text, /执行环境已变化/);
    assert.equal(bodies.length, 1);
    assert.equal(result.commandApprovalPending, true);
    assert.equal(result.continuationState?.commands[0]?.[1].approvalPending, true);
    assert.equal(executions.length, 0); assert.equal(queries.length, 0);
    assert.deepEqual(await operationJournal(sessionId, shellWorkspace)!.pending(), []);
    assert.notEqual(projectTaskCompletion(result, result.toolCalls).status, 'done');
  } finally { refusedBeforeStart = false; }
});
test('同名服务更换地址后，两类恢复均不得向旧连接查询', async () => {
  const { prepareMcpOperation, inspectMcpOperation } = await import('../api/mcpOperationRecovery');
  const { prepareShellOperation, inspectShellOperation } = await import('../api/shellOperationRecovery');
  const { recoveryCall } = await import('./mcp-recovery-fixture');
  const shell = prepareShellOperation(shellCall, shellWorkspace, [server])!;
  const mcp = prepareMcpOperation(recoveryCall, [server])!;
  const context = { workspace: shellWorkspace, servers: [server], allowed: () => true };
  queries.length = 0;
  await connectMcpServer({ ...server, endpoint: 'previous-synthetic-connection' });
  assert.equal(await inspectMcpOperation(mcp.proof, context), false);
  assert.equal(await inspectShellOperation(shell.proof, context), false);
  assert.equal(queries.length, 0);
  await connectMcpServer(server);
  lastOperation = mcp.proof;
  assert.equal(await inspectMcpOperation(mcp.proof, context), true);
  lastOperation = shell.proof;
  assert.equal(await inspectShellOperation(shell.proof, context), true);
  assert.equal(queries.length, 2);
});
test('实际Agent恢复只查外部状态，本地命令失败继续保持未完成', async () => {
  await connectMcpServer(server);
  configure(); executions.length = 0; queries.length = 0; bodies.length = 0; failCommand = true;
  const states: import('../api/continuationState').ContinuationState[] = [];
  const recoveryOptions = { ...options, sessionId: 'shell-resume-debt', onApprovalRequest: async () => 'approve' as const, onContinuationState: state => states.push(state) };
  try {
    replies = [[shellCall], '发布回执丢失，结果待核对'];
    await runAgent('执行已授权的合成发布', recoveryOptions);
    assert.equal(executions.length, 1); assert.equal(states.at(-1)?.operationReceipts?.length, 1);
    const saved = states.at(-1)!; failCommand = false;
    replies = ['已确认外部发布完成，本地失败仍需处理'];
    const resumed = await runAgent('继续核对原发布', { ...recoveryOptions, continuationState: saved });
    assert.equal(queries.length, 1); assert.equal(executions.length, 1);
    assert.deepEqual(states.at(-1)?.operationReceipts, []);
    assert.notEqual(projectTaskCompletion(resumed, resumed.toolCalls).status, 'done');
    assert.match(JSON.stringify(bodies.at(-1)), /外部目标已确认完成/);
  } finally { failCommand = false; }
});
test('批准后参数变化及新增配置发布不能沿用旧授权', async () => {
  for (const originallyConfigured of [true, false]) {
    configure(); executions.length = 0; bodies.length = 0;
    const call = structuredClone(shellCall);
    if (!originallyConfigured) call.arguments.args = ['explain.mjs'];
    replies = [[call], '参数已变化，本次没有执行'];
    await runAgent('处理已授权的合成命令', { ...options, sessionId: 'shell-approval-change-' + originallyConfigured,
      permissionPolicy: { version: 1, allow: [], deny: [], ask: [{ tool: 'exec_command' }] },
      onApprovalRequest: async request => { request.tool.arguments.args = originallyConfigured ? ['other.mjs'] : shellCall.arguments.args; return 'approve'; },
    });
    assert.equal(executions.length, 0); assert.match(JSON.stringify(bodies), /APPROVAL_ARGUMENTS_CHANGED/);
  }
});
test('环境变化后续做普通命令仍要逐次确认，实际执行成功才清除待确认记录', async () => {
  configure(); executions.length = 0;
  const sessionId = 'plain-shell-resume';
  const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['plain.mjs'] } };
  const tracker = createContinuationTracker(sessionId, shellWorkspace);
  tracker.observe(command, { success: false, commandNotStarted: true, error: '命令未启动' }, false);
  const continuationState = tracker.snapshot();
  let confirmations = 0;
  replies = [[command], '命令执行完毕'];
  const resumed = await runAgent('继续', { ...options, sessionId, continuationState, onApprovalRequest: async request => {
    confirmations++; assert.equal(request.mandatory, true); assert.match(request.summary, /上次命令未启动/); return 'approve';
  } });
  assert.equal(confirmations, 1); assert.equal(executions.length, 1);
  assert.deepEqual(resumed.continuationState?.commands, []);
  assert.equal(resumed.commandApprovalPending, undefined);
});
test('外部确认不能清除独立验证失败与停止未确认', async () => {
  await connectMcpServer(server);
  configure(); const sessionId = 'shell-resume-validation';
  const tracker = createContinuationTracker(sessionId, shellWorkspace);
  tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'] } }, { success: false, result: { exit_code: 1 }, error: 'synthetic verification failure' }, true);
  const fact = { kind: 'git_stop_unconfirmed' as const, operation: 'exec_command', cleanup_timeout_ms: 1, process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' };
  const stop = markStopUnconfirmed(new Error('synthetic stop failure'), fact);
  assert(stop);
  const { prepareShellOperation } = await import('../api/shellOperationRecovery');
  const plan = prepareShellOperation(shellCall, shellWorkspace, [server])!;
  const journal = operationJournal(sessionId, shellWorkspace)!;
  const id = await journal.begin(shellCall, undefined, undefined, plan.proof);
  tracker.observe(shellCall, { success: false, outcomeUnknown: true, operationReceiptId: id, stopFailure: fact }, false);
  tracker.pendingOperations(journal.key, [id]);
  lastOperation = plan.proof; executions.length = 0; queries.length = 0;
  replies = ['外部发布已核对，验证与停止问题仍需处理'];
  const originalDebt = tracker.snapshot();
  const resumed = await runAgent('继续核对外部发布', { ...options, sessionId, continuationState: originalDebt });
  assert.equal(queries.length, 1); assert.equal(executions.length, 0);
  assert.equal(resumed.verification?.status, 'failed');
  assert.equal(resumed.commandIncomplete, true);
  assert(originalDebt.commands.length > 0);
  assert.deepEqual(resumed.continuationState?.commands, originalDebt.commands);
  assert.notEqual(projectTaskCompletion(resumed, resumed.toolCalls).status, 'done');
});
test('没有原生持久会话时配置发布明确拒绝，不静默丢失恢复身份', async () => {
  configure(); executions.length = 0;
  const { executeTool } = await import('../api/tools');
  await assert.rejects(executeTool(shellCall, { workspacePath: shellWorkspace }), /原生持久会话/);
  assert.equal(executions.length, 0);
});
test('一次性Node兼容会话不能把内存日志伪装成可重启恢复', async () => {
  configure(); executions.length = 0;
  const { executeTool } = await import('../api/tools');
  window.__CODEGHOST_EPHEMERAL_HISTORY__ = true;
  try {
    await assert.rejects(executeTool(shellCall, { sessionId: 'ephemeral-shell-recovery', workspacePath: shellWorkspace }), /原生持久会话/);
    assert.equal(executions.length, 0);
    assert.equal((await operationJournal('ephemeral-shell-recovery', shellWorkspace)!.pending()).length, 0);
  } finally { delete window.__CODEGHOST_EPHEMERAL_HISTORY__; }
});
test.after(() => persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify(settings)));
