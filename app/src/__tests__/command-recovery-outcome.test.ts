import assert from 'node:assert/strict';
import { commandRecoveryBlocked, createCommandFailureGuard, createProgressGuard } from '../api/progressGuard';
import { classifyToolFailure, describeToolRecovery } from '../api/toolRecovery';
import { commandNoMatches, commandSucceeded } from '../api/commandOutcome';
import { inspectCommandObservation, inspectVerificationResult } from '../api/commandVerificationEvidence';
import { createDeliveryTracker } from '../api/taskDelivery';
import { formatToolResults } from '../api/toolOutput';
import { createVerificationState } from '../api/verificationState';
import { projectTaskCompletion } from '../api/taskOutcome';
import { createActivityStore } from '../api/agentActivity';
import { collectTaskArtifacts } from '../api/artifacts';
import type { ToolCall, ToolResult } from '../api/tools';

const workspace = 'D:/project';
const command = (cmd: string, args: string[], cwd = workspace): ToolCall => ({
  name: 'exec_command', arguments: { cmd, args, cwd },
});
const result = (success: boolean, error = '', exitCode: number | null = success ? 0 : 1): ToolResult => ({
  success, error: error || undefined, result: { success, stdout: '', stderr: error, exit_code: exitCode,
    diagnostics: [], test_failures: [], workspace_changes: { paths: [], total: 0, complete: true } },
});
const unavailable = result(false, '无法启动命令：系统找不到指定的文件。 (os error 2)', null);
const observed = { complete: true, total: 1, paths: ['lib/sum.cjs'], entries: [{path:'lib/sum.cjs', kind:'file'}], verification_invalidated:true };
const edited = result(true);
edited.result.workspace_changes = observed;
assert.equal(inspectCommandObservation(observed).status, 'changed');
assert.equal(inspectVerificationResult(edited).passed, false);
assert.equal(inspectCommandObservation({...observed, complete:false}).status, 'unavailable');
assert.equal(inspectCommandObservation({...observed, paths:[], entries:[], total:0}).status, 'unavailable');
const delivered = createDeliveryTracker();
delivered.observe(command('node', ['worker.cjs']), edited);
assert.deepEqual(delivered.snapshot(true).changedPaths, ['lib/sum.cjs']);
assert.equal(commandRecoveryBlocked(unavailable), false, '缺少执行入口应允许诊断恢复，而非当作用户拒绝');
const cancelledCommand = result(false, '执行已取消', null);
cancelledCommand.result!.cancelled = true;
assert.equal(classifyToolFailure(command('git', ['push']), cancelledCommand), 'outcome-unknown',
  '命令取消后不能假定远端写入未发生');
const unconfirmedStop = {
  kind: 'git_stop_unconfirmed', operation: 'exec_command', cleanup_timeout_ms: 500,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: 'timeout',
} satisfies NonNullable<ToolResult['stopFailure']>;
assert.equal(classifyToolFailure(command('git', ['push']), { ...cancelledCommand, stopFailure: unconfirmedStop }), 'outcome-unknown',
  '停止未确认必须保留命令结果未知状态');
const mcpCall: ToolCall = { name: 'mcp_call_tool', arguments: { server_id: 'docs', tool_name: 'publish', arguments: {} } };
const cancelledMcpCall = result(false, 'MCP 调用已取消', null);
cancelledMcpCall.result!.cancelled = true;
const mcpRecovery = describeToolRecovery(mcpCall, cancelledMcpCall);
assert.equal(mcpRecovery.recovery?.kind, 'outcome-unknown');
assert.match(mcpRecovery.recovery?.instruction || '', /先只读核对/);
assert.match(formatToolResults([mcpRecovery], [mcpCall]), /先只读核对/,
  '修复提示必须随工具结果进入后续模型上下文');
assert.equal(classifyToolFailure(mcpCall, { success: false, error: 'AbortError: This operation was aborted' }), 'outcome-unknown',
  'MCP 宿主中止后不得假定服务端副作用未发生');
assert.equal(classifyToolFailure({ name: 'read_file', arguments: { path: 'README.md' } }, cancelledMcpCall), 'blocked',
  '只读调用取消仍作为已阻止处理');
for (const error of ['用户拒绝执行', 'Permission denied EPERM', '安全策略禁止该命令']) {
  assert.equal(commandRecoveryBlocked(result(false, error)), true);
}
assert.equal(commandRecoveryBlocked({ ...unavailable, result: { ...unavailable.result, cancelled: true } }), true);

const wrappers = createCommandFailureGuard([], workspace);
wrappers.observe(command('npm', ['test']), unavailable);
assert.equal(wrappers.recoverable(), true);
wrappers.observe(command('npm.cmd', ['test'], 'D:/other'), result(true));
assert.equal(wrappers.incomplete(), true, '其他目录不能销账');
wrappers.observe(command('npm.cmd', ['run', 'build']), result(true));
assert.equal(wrappers.incomplete(), true, '不同检查不能销账');
const resumed = createCommandFailureGuard(JSON.parse(JSON.stringify(wrappers.snapshot())), workspace);
resumed.observe(command('npm.cmd', ['test']), result(true));
assert.equal(resumed.incomplete(), false, '仅执行入口不可用时，相同参数目录的已知 Windows wrapper 成功可恢复');
const realFailure = createCommandFailureGuard([], workspace);
realFailure.observe(command('npm', ['test']), result(false, 'FAIL auth.test.ts'));
realFailure.observe(command('npm.cmd', ['test']), result(true));
assert.equal(realFailure.incomplete(), true, '真实脚本失败不能靠不同入口的成功覆盖');

const environment = inspectVerificationResult(unavailable);
assert.equal(environment.check?.status, 'not-run', '命令未启动不能判为项目验证失败');
assert.equal(environment.check?.failureKind, 'environment');
const checks = createVerificationState(workspace);
checks.observe(command('npm', ['test']), environment.check!, 0);
assert.equal(checks.snapshot(0)?.status, 'not-run');
checks.observe(command('npm.cmd', ['test']), { status: 'passed', exitCode: 0 }, 1);
assert.equal(checks.snapshot(1)?.status, 'passed');
assert.equal(checks.snapshot(1)?.checks?.length, 1);
const genuineChecks = createVerificationState(workspace);
genuineChecks.observe(command('npm', ['test']), { status: 'failed', exitCode: 1 }, 0);
genuineChecks.observe(command('npm.cmd', ['test']), { status: 'passed', exitCode: 0 }, 1);
assert.equal(genuineChecks.snapshot(1)?.status, 'failed');
assert.equal(inspectVerificationResult(result(false, 'Cannot find module ./src/missing.ts')).check?.status, 'failed',
  '项目依赖或源码错误不能被归为工具未启动');
const search = command('rg', ['not-present', '.']);
const noMatches = result(false, '', 1);
const searchCompleted = { ...noMatches, success: true };
assert.equal(commandNoMatches(search, noMatches.result), true);
assert.equal(commandSucceeded(search, searchCompleted), true);
assert.equal(commandSucceeded(search, { ...noMatches, error: 'Hook 拒绝执行' }), false);
const progress = createProgressGuard();
for (let attempt = 0; attempt < 6; attempt++) assert.equal(progress([search], [searchCompleted]), 'continue');
for (const invalid of [
  command('git', ['diff', '--check']),
  { ...search, arguments: { ...search.arguments, verification: true } },
  command('rg', ['--pre=custom.exe', 'pattern']),
]) assert.equal(commandNoMatches(invalid, noMatches.result), false);
for (const payload of [
  { ...noMatches.result, exit_code: 2 }, { ...noMatches.result, stderr: 'permission denied' },
  { ...noMatches.result, cancelled: true }, { ...noMatches.result, output_truncated: true },
  { ...noMatches.result, workspace_changes: undefined },
  { ...noMatches.result, workspace_changes: { paths: [], total: 0, complete: true, reason: 'scan error' } },
]) assert.equal(commandNoMatches(search, payload), false);

const reads = createCommandFailureGuard([], workspace);
reads.observe(command('type', ['README.md']), result(false, '读取指令不支持'));
reads.observe(command('cat', ['README.md']), { ...result(true), result: { ...result(true).result,
  stdout: 'partial\n[CodeGhost：输出超过 1 MiB，后续内容已截断，但管道已持续排空]\n' } });
assert.equal(reads.incomplete(), true, '原生命令的截断标记不能作为完整读取恢复证据');
reads.observe(command('cat', ['README.md']), result(true));
assert.equal(reads.incomplete(), false, '相同完整文件的成功读取可以恢复其他纯读入口');

const store = createActivityStore();
const activity = store.begin('recovered', workspace);
const failedRead = command('type', ['README.md']);
activity.toolStarted(failedRead);
activity.toolFinished(failedRead, result(false, '读取指令不支持'));
const fullRead = { name: 'read_file', arguments: { path: 'README.md' } };
activity.toolStarted(fullRead);
activity.toolFinished(fullRead, { success: true, result: '# Project\nComplete file.' });
const records = store.get('recovered')!;
const recoveredEntry = records.entries.find(entry => entry.commandEvidence)!;
assert.equal(recoveredEntry.status, 'failed', '原始执行失败事实留在日志');
assert.equal(recoveredEntry.commandEvidence?.recovered, true, '恢复证据应标记原指令已恢复');
const artifacts = collectTaskArtifacts({ activity: records });
assert.equal(artifacts.find(artifact => artifact.kind === 'command')?.status, 'ok', '已恢复历史不再制造未解决操作告警');
assert.match(artifacts.find(artifact => artifact.kind === 'command')?.detail || '', /已恢复/);

assert.equal(projectTaskCompletion({ rejectedCalls: 0, commandIncomplete: true, commandExecutionPending: true }, 1).status, 'pending',
  '尚未恢复的执行问题是待继续，不直接等于项目失败');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, verification: { status: 'failed' } }, 1).status, 'pending');
assert.equal(projectTaskCompletion({ rejectedCalls: 0 }, 2).status, 'done');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, stalled: true, verification: environment.check }, 2).status, 'pending');
const scopedStore = createActivityStore();
const scoped = scopedStore.begin('scoped', workspace);
for (const [call, outcome] of [[command('node', ['check.cjs']), result(false)],
  [command('node', ['check.cjs'], 'D:/other'), result(true)]] as const) {
  scoped.toolStarted(call); scoped.toolFinished(call, outcome);
}
const scopedArtifacts = collectTaskArtifacts({ activity: scopedStore.get('scoped') });
assert.equal(scopedArtifacts.filter(artifact => artifact.kind === 'command').length, 2);
assert.equal(scopedArtifacts.filter(artifact => artifact.status === 'failed').length, 1, '不同目录的同名命令不得相互覆盖');
console.log('指令恢复与任务终态：环境分类、严格等价恢复、完整读取、历史保留和真实失败负控制通过');
