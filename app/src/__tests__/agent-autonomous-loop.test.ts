import assert from 'node:assert/strict';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import type { ChatMessage } from '../api/chat';
import type { AgentOptions } from '../api/agentTypes';
import type { ToolCall } from '../api/tools';
import { markStopUnconfirmed, type GitStopFailure } from '../api/executionFailure';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
const executions: any[] = [];
const interruptedContexts: ChatMessage[][] = [];
let executionFailure = '';
let cancelInFlightCommand: ((completed: boolean) => void) | undefined;
let cancelInFlightMcp: (() => void) | undefined;
const mcpInvocations: unknown[] = [];
let mcpReturnsError = false;
let recoveryOperation: { operation_id: string; arguments_digest: string } | undefined;
let recoveryQueries = 0;
let recoveryWrites = 0;
const invoke = async (command: string, args: any = {}) => {
  if (command === 'mcp_connect') return { server_id: args.request.server_id, name: 'Code Mode Fixture', connected: true, pid: 0, tools: [] };
  if (command === 'mcp_list_tools') return [{ server_id: 'code-mode', server_name: 'Fixture', name: 'lookup', description: '只读合成查询', input_schema: { type: 'object' } }];
  if (command === 'get_api_key') return 'synthetic-key';
  if (command === 'workspace_code_version') return { fingerprint: 'a'.repeat(64), files: 1, capturedAt: 1, scope: 'non-ignored-workspace' };
  if (command === 'path_exists' && args.path === '.codeghost/permissions.json' && args.workspacePath === 'D:/fixture/autonomous') {
    return { success: true, data: false };
  }
  if (command === 'checkpoint_capture') return null;
  if (command === 'cancel_command') return null;
  if (command === 'mcp_call_tool') {
    if (args.serverId === 'recovery-fixture') {
      if (args.toolName === 'deployment_status') {
        recoveryQueries++;
        assert.deepEqual(args.arguments, recoveryOperation);
        return { content: [{ type: 'text', text: JSON.stringify({ ...recoveryOperation, state: 'completed' }) }] };
      }
      assert.equal(args.toolName, 'deploy');
      recoveryWrites++;
      recoveryOperation = { operation_id: args.arguments.operation_id, arguments_digest: args.arguments.arguments_digest };
      throw new Error('network timeout after synthetic deployment');
    }
    mcpInvocations.push(args);
    if (cancelInFlightMcp) cancelInFlightMcp();
    if (executionFailure) throw new Error(executionFailure);
    return { isError: mcpReturnsError, content: [{ type: 'text', text: mcpReturnsError ? '发布校验失败' : 'MCP 合成操作完成' }] };
  }
  if (command === 'write_file') return { success: true, changed: true, fileChange: { path: args.path, existedBefore: false } };
  if (command === 'exec_command') {
    executions.push(args);
    if (cancelInFlightCommand) {
      const completed = executionFailure !== 'cancelled-by-host';
      cancelInFlightCommand(completed);
      if (!completed) return { success: false, cancelled: true, exit_code: null, stdout: '', stderr: '命令执行已取消' };
    }
    if (executionFailure === 'stop-unconfirmed') {
      const failure: GitStopFailure = { kind: 'git_stop_unconfirmed', operation: 'exec_command', cleanup_timeout_ms: 500,
        process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: 'fixture' };
      throw markStopUnconfirmed(new Error('命令停止未确认'), failure);
    }
    if (executionFailure) throw new Error(executionFailure);
    return { success: true, exit_code: 0, stdout: 'synthetic assertions passed', stderr: '', workspace_changes: { paths: [], total: 0, complete: true } };
  }
  throw new Error('Unexpected native command: ' + command);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
installPersistentKvFixture();
const bodies: any[] = [];
let replies: Array<string | ToolCall[]> = [];
globalThis.fetch = async (_input, init) => {
  bodies.push(JSON.parse(String(init?.body)));
  const reply = replies.shift() ?? '已说明当前结果';
  const delta = typeof reply === 'string' ? { content: reply } : { tool_calls: reply.map((call, index) => ({
    index, id: 'call_' + bodies.length + '_' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
  })) };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { projectTaskCompletion } = await import('../api/taskOutcome');
let acceptedApprovals = 0;
let mandatoryApprovalRequests = 0;
const options: AgentOptions = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 8,
  autoVerifyAfterEdits: false, workspacePath: 'D:/fixture/autonomous', onInterruptedContext: messages => { interruptedContexts.push(messages); },
  onApprovalRequest: async request => {
    acceptedApprovals++;
    if (request.mandatory) mandatoryApprovalRequests++;
    return 'approve';
  } };
const command = (cmd = 'npm', args = ['run', 'test:unit']): ToolCall[] => [{ name: 'exec_command', arguments: { cmd, args } }];
const handoff = '请你自行执行 npm run test:unit，然后运行 git commit 和 git push。';
const reset = () => { bodies.length = 0; executions.length = 0; interruptedContexts.length = 0; executionFailure = ''; acceptedApprovals = 0; mandatoryApprovalRequests = 0; };

reset();
replies = [handoff, command(), command('git', ['commit', '-m', '合成改动']), command('git', ['push']), '已实际完成测试及获准的提交推送。'];
const recovered = await runAgent('运行测试并提交推送本轮改动', options);
assert.equal(executions.length, 3);
assert.equal(acceptedApprovals, 1, 'Shell 远程推送必须取得单次人工批准');
assert.equal(mandatoryApprovalRequests, 1);
assert.equal(projectTaskCompletion(recovered, recovered.toolCalls).status, 'done');
assert.match(JSON.stringify(bodies[0].messages[0]), /autonomous_execution_contract/);
assert.match(JSON.stringify(bodies[1]), /autonomous_execution_required/);
assert.equal(bodies.length, 5, '纠偏后成功的操作不重复执行');

reset();
executionFailure = 'stop-unconfirmed';
replies = [[command('git', ['push'])[0], { name: 'git_commit', arguments: { message: '同批未执行' } }]];
await assert.rejects(runAgent('推送当前分支并记录版本', { ...options, workspacePath: 'D:/fixture/uncertain-command',
  permissionPolicy: { version: 1, deny: [], allow: [], ask: [] } }), /命令停止未确认/);
assert.equal(executions.length, 1, '停止未确认后不执行同批后续工具');
const interruptedExchange = interruptedContexts.at(-1)?.flatMap(message => message.toolExchange ?? []) ?? [];
assert.equal(interruptedExchange.length, 2, '中断上下文保留当前操作和同批未执行操作的完整配对');
assert.match(interruptedExchange[0].content, /outcome-unknown/);
assert.match(interruptedExchange[0].content, /只读核对/);
assert.match(interruptedExchange[1].content, /整批后续调用均已停止/);

for (const completed of [false, true]) {
  reset();
  const stop = new AbortController();
  const observed: Array<{ name: string; success: boolean }> = [];
  executionFailure = completed ? '' : 'cancelled-by-host';
  cancelInFlightCommand = () => stop.abort();
  replies = [[...command('node', ['report.cjs']), ...command('node', ['follow-up.cjs'])]];
  try {
    await assert.rejects(runAgent('运行项目报告和后续检查', { ...options, signal: stop.signal,
      onToolCall: (call, result) => observed.push({ name: call.name, success: result.success }), }), { name: 'AbortError' });
  } finally {
    cancelInFlightCommand = undefined;
  }
  assert.equal(executions.length, 1, '用户停止后，同批第二个调用不能启动');
  assert.equal(bodies.length, 1, '用户停止后不能发送下一次模型请求');
  const exchange = interruptedContexts.at(-1)?.flatMap(message => message.toolExchange ?? []) ?? [];
  assert.equal(exchange.length, 2, '用户停止后，续办上下文必须保留当前回执和未启动调用');
  assert.notEqual(exchange[0].call.id, exchange[1].call.id);
  assert.equal(exchange[0].isError, !completed);
  assert.match(exchange[0].content, completed ? /synthetic assertions passed/ : /outcome-unknown/);
  assert.match(exchange[1].content, /本次调用未执行/);
  assert.deepEqual(observed, [{ name: 'exec_command', success: completed }]);
}

const publishingCall: ToolCall = { name: 'mcp_call_tool', arguments: { server_id: 'fixture', tool_name: 'publish', arguments: {} } };
reset();
mcpReturnsError = true;
replies = [[publishingCall], '远端发布已经完成。'];
const mcpFailed = await runAgent('发布当前候选', options);
mcpReturnsError = false;
assert.equal(mcpFailed.successfulToolCalls, 0, 'MCP 明确的错误回执不能计为成功工具调用');
assert.equal(projectTaskCompletion(mcpFailed, mcpFailed.toolCalls).status, 'pending');
reset();
mcpInvocations.length = 0;
executionFailure = 'network timeout';
replies = [[publishingCall], '远端发布已经完成。'];
const outcomePending = await runAgent('发布当前候选', options);
assert.equal(mcpInvocations.length, 1);
assert.equal(projectTaskCompletion(outcomePending, outcomePending.toolCalls).status, 'pending',
  '没有最终结果的 MCP 操作必须保持待核对，模型总结不能覆盖回执');
assert.match(outcomePending.text, /结果未知.*只读核对/);

reset();
mcpInvocations.length = 0;
replies = [[publishingCall], '远端返回已完成。'];
const outcomeCompleted = await runAgent('发布当前候选', options);
assert.equal(mcpInvocations.length, 1);
assert.equal(projectTaskCompletion(outcomeCompleted, outcomeCompleted.toolCalls).status, 'done');

reset();
mcpInvocations.length = 0;
executionFailure = 'MCP 连接已自动恢复；为避免重复执行有副作用的工具，本次调用未重试，请确认状态后重新运行';
replies = [[publishingCall], '连接已恢复，远端发布成功。'];
const recoveredConnection = await runAgent('发布当前候选', options);
assert.equal(mcpInvocations.length, 1, 'MCP 重连不能重放工具调用');
assert.equal(projectTaskCompletion(recoveredConnection, recoveredConnection.toolCalls).status, 'pending',
  'MCP 重连只恢复连接，原调用必须保持结果待核对');
assert.match(recoveredConnection.text, /结果未知.*只读核对/);

reset();
mcpInvocations.length = 0;
const stopMcp = new AbortController();
executionFailure = 'MCP 调用已取消';
cancelInFlightMcp = () => stopMcp.abort();
replies = [[publishingCall, ...command('node', ['follow-up.cjs'])]];
try {
  await assert.rejects(runAgent('发布当前候选并检查', { ...options, signal: stopMcp.signal }), { name: 'AbortError' });
} finally {
  cancelInFlightMcp = undefined;
}
assert.equal(mcpInvocations.length, 1);
assert.equal(executions.length, 0, 'MCP 在途取消后，同批后续命令不能启动');
assert.equal(bodies.length, 1, 'MCP 在途取消后不能发送下一轮模型请求');
const interruptedMcp = interruptedContexts.at(-1)?.flatMap(message => message.toolExchange ?? []) ?? [];
assert.deepEqual(interruptedMcp.map(item => item.call.name), ['mcp_call_tool', 'exec_command']);
assert.match(interruptedMcp[0].content, /outcome-unknown/);
assert.match(interruptedMcp[1].content, /本次调用未执行/);

reset();
replies = [command(), handoff, handoff, handoff];
const unfinished = await runAgent('运行项目测试', options);
assert.equal(executions.length, 1);
assert.equal(bodies.length, 4, '最多纠偏两次，不无限请求模型');
assert.equal(unfinished.planIncomplete, true);
assert.equal(projectTaskCompletion(unfinished, unfinished.toolCalls).status, 'pending');
assert.match(unfinished.text, /交给用户手动执行不能算作自主完成/);

reset();
replies = [handoff, command(), '测试通过'];
const boundary = await runAgent('运行项目测试', { ...options, maxIterations: 1 });
assert.equal(executions.length, 1);
assert.equal(bodies.length, 3);
assert.equal(boundary.budgetExhausted, false);
assert.equal(projectTaskCompletion(boundary, boundary.toolCalls).status, 'done');

for (const failure of ['Permission denied EPERM', 'command not found']) {
  reset();
  executionFailure = failure;
  replies = [command(), handoff];
  const blocked = await runAgent('运行项目测试', options);
  assert.equal(executions.length, 1);
  assert.equal(bodies.length, 2);
  assert.doesNotMatch(JSON.stringify(bodies), /autonomous_execution_required/);
  assert.notEqual(projectTaskCompletion(blocked, blocked.toolCalls).status, 'done');
}

reset();
replies = [command(), handoff];
const denied = await runAgent('运行项目测试', { ...options, permissionPolicy: { version: 1,
  allow: [], ask: [], deny: [{ tool: 'exec_command' }] } });
assert.equal(executions.length, 0);
assert.equal(bodies.length, 2);
assert.notEqual(projectTaskCompletion(denied, denied.toolCalls).status, 'done');
assert.doesNotMatch(JSON.stringify(bodies), /autonomous_execution_required/);

reset();
replies = [handoff, command('node', ['report.cjs']), '已完成项目报告命令。'];
const commandBoundary = await runAgent('执行项目报告命令', { ...options, maxIterations: 1 });
assert.equal(executions.length, 1);
assert.equal(bodies.length, 3);
assert.equal(commandBoundary.budgetExhausted, false);
assert.equal(projectTaskCompletion(commandBoundary, commandBoundary.toolCalls).status, 'done');

reset();
let approvals = 0;
replies = [command()];
const rejected = await runAgent('运行项目测试', { ...options, permissionPolicy: { version: 1,
  allow: [], deny: [], ask: [{ tool: 'exec_command' }] }, onApprovalRequest: async () => { approvals++; return 'reject'; } });
assert.equal(approvals, 1);
assert.equal(executions.length, 0);
assert.equal(rejected.rejectedCalls, 1);
assert.equal(bodies.length, 1);

reset();
replies = [handoff];
await runAgent('解释如何运行项目测试，不要修改文件', options);
assert.equal(executions.length, 0);
assert.equal(bodies.length, 1);

reset();
replies = [handoff];
await runAgent('运行项目测试', { ...options, allowedTools: ['read_file'] });
assert.equal(executions.length, 0);
assert.equal(bodies.length, 1);

reset();
replies = [handoff];
await runAgent('运行项目测试', { ...options, mode: 'autoedit' });
assert.equal(bodies.length, 1);
assert.doesNotMatch(JSON.stringify(bodies), /autonomous_execution_contract|autonomous_execution_required/);

reset();
replies = Array(4).fill('\x60\x60\x60tool\n{"name":"exec_command","arguments":{"cmd":"npm","args":["test"]}}\n\x60\x60\x60');
await assert.rejects(runAgent('解释工具调用格式，不要实际执行', options), /TOOL_FORMAT_RECOVERY_EXHAUSTED/);
assert.equal(executions.length, 0, '正文伪造的工具调用绝不执行');
assert.equal(bodies.length, 4, '格式修正三次后停止，不执行正文调用');

reset();
const controller = new AbortController();
controller.abort();
await assert.rejects(runAgent('运行项目测试', { ...options, signal: controller.signal }));
assert.equal(executions.length, 0);
assert.equal(bodies.length, 0);
console.log('PASS: autonomous execution, bounded recovery, approval/deny/cancel, whitelist and protocol boundaries');

const { persistentStorage } = await import('../api/persistentKv');
const { getAgentSettings, newMcpServer } = await import('../api/agentSettings');
const { connectMcpServer } = await import('../api/mcp');
const beforeCodeModeSettings = getAgentSettings();
const codeModeServer = { ...newMcpServer(), id: 'code-mode', endpoint: 'fixture-only', enabled: true, codeModeReadOnlyTools: ['lookup'] };
codeModeServer.codeModeTrustDigest = (await import('../api/mcpCodeMode')).codeModeTrustIdentity(codeModeServer);
await connectMcpServer(codeModeServer);
persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ ...beforeCodeModeSettings, mcpServers: [codeModeServer] }));
const codeModeCall: ToolCall = { name: 'mcp_code_mode', arguments: { script: 'const x = await tools.call("code-mode/lookup", {}); const y = await tools.call("code-mode/lookup", {value: x.content[0].text}); return {answer: y.content[0].text};' } };
try {
  reset(); mcpInvocations.length = 0;
  replies = [[{ name: 'mcp_list_tools', arguments: {} }], [codeModeCall], '已得到批量查询结果'];
  const result = await runAgent('执行已获准的批量信息查询', { ...options, allowedTools: ['mcp_list_tools', 'mcp_code_mode', 'mcp_call_tool'] });
  assert.equal(mcpInvocations.length, 2, '生产循环单次 Code Mode 请求实际组合两次工具调用');
  assert.equal(projectTaskCompletion(result, result.toolCalls).status, 'done');
  assert.match(JSON.stringify(bodies.at(-1)), /completedCalls/);
  reset(); mcpInvocations.length = 0;
  replies = [[{ name: 'mcp_list_tools', arguments: {} }], [codeModeCall], '已说明受限结果'];
  await runAgent('执行已获准的批量信息查询', { ...options, allowedTools: ['mcp_list_tools', 'mcp_code_mode', 'mcp_call_tool'],
    permissionPolicy: { version: 1, deny: [{ tool: 'mcp_call_tool' }], allow: [], ask: [] } });
  assert.equal(mcpInvocations.length, 0, 'Code Mode 不绕过被禁止的内部工具');
} finally { persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify(beforeCodeModeSettings)); }

const { recoveryServer, recoveryCall } = await import('./mcp-recovery-fixture');
const recoverySettings = getAgentSettings();
const recoveryConfig = recoveryServer();
const recoveredStates: import('../api/continuationState').ContinuationState[] = [];
try {
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ ...recoverySettings, mcpServers: [recoveryConfig] }));
  await connectMcpServer(recoveryConfig);
  reset(); replies = [[recoveryCall], '远端操作回执丢失，等待核对。'];
  const recoveryOptions: AgentOptions = { ...options, sessionId: 'mcp-recovery-agent', workspacePath: 'D:/fixture/recovery-agent',
    permissionPolicy: { version: 1, deny: [], ask: [], allow: [] },
    onContinuationState: state => recoveredStates.push(state) };
  const pendingDeployment = await runAgent('发布获准的合成候选', recoveryOptions);
  assert.equal(projectTaskCompletion(pendingDeployment, pendingDeployment.toolCalls).status, 'pending');
  assert.equal(recoveryWrites, 1);
  const saved = recoveredStates.at(-1)!;
  assert.equal(saved.operationReceipts?.length, 1);
  assert.equal(saved.mcpFailures?.length, 1);
  reset(); replies = ['已通过只读状态工具确认原操作完成，没有重复发布。'];
  const resumedDeployment = await runAgent('继续核对先前发布结果', { ...recoveryOptions, continuationState: saved });
  assert.equal(recoveryQueries, 1, 'Agent恢复路径只读查询原操作');
  assert.equal(recoveryWrites, 1, '恢复路径不得再次发送写操作');
  assert.deepEqual(recoveredStates.at(-1)?.operationReceipts, []);
  assert.deepEqual(recoveredStates.at(-1)?.mcpFailures, []);
  assert.equal(projectTaskCompletion(resumedDeployment, resumedDeployment.toolCalls).status, 'done', '精确核对后清除当前任务的已归属债务');
  console.log('PASS MCP实际Agent续办：回执丢失→只读核对→解除对应债务，写操作始终一次');
} finally { persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify(recoverySettings)); }
