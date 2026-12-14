import assert from 'node:assert/strict';
import { fixtureVersion } from './workspace-version-fixture';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import type { ToolCall } from '../api/tools';
import { createActivityStore } from '../api/agentActivity';
import { collectTaskArtifacts } from '../api/artifacts';
import { taskResultPresentation } from '../api/taskResultPresentation';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
let exitCodes: number[] = [];
let blocked = false;
let changed = false;
let launcherUnavailable = false;
const executions: unknown[] = [];
const files = new Map<string, string>();
const invoke = async (command: string, args: any = {}) => {
  if (command === 'get_api_key') return 'synthetic-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') return { success: true, data: '# Project\nA local development project.' };
  if (command === 'create_checkpoint') return { runId: args?.runId, createdAt: new Date().toISOString(),
    label: args?.label, fileCount: args?.paths.length, paths: args?.paths, totalBytes: 0 };
  if (command === 'workspace_code_version') return fixtureVersion(files);
  if (command === 'write_file') {
    const previous = files.get(args.path);
    files.set(args.path, args.content);
    return { success: true, changed: previous !== args.content, fileChange: { path: args.path, existedBefore: previous !== undefined } };
  }
  if (command === 'discover_project_check_report') return {
    checks: launcherUnavailable ? [] : [{ label: '本地检查', cmd: 'node', args: ['verify.cjs'] }],
    unavailable: launcherUnavailable ? ['npm'] : [],
  };
  if (command === 'exec_command') {
    executions.push(args);
    if (blocked) throw new Error('Permission denied EPERM');
    if (launcherUnavailable && executions.length === 1) {
      throw new Error('无法启动命令：系统找不到指定的文件。 (os error 2)');
    }
    const exitCode = exitCodes.shift() ?? 0;
    if (changed) files.set('sum.cjs', String(executions.length));
    return { success: exitCode === 0, exit_code: exitCode, stdout: exitCode ? 'assertion failed' : 'assertions passed', stderr: '',
      workspace_changes: { paths: changed ? ['sum.cjs'] : [], total: changed ? 1 : 0, complete: true,
        ...(!changed ? { code_version: fixtureVersion(files) } : {}) } };
  }
  throw new Error(`Unexpected native command: ${command}`);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
installPersistentKvFixture();
const bodies: any[] = [];
let replies: Array<string | ToolCall[]> = [];
globalThis.fetch = async (_input, init) => {
  bodies.push(JSON.parse(String(init?.body)));
  const reply = replies.shift() ?? '已说明当前结果';
  const delta = typeof reply === 'string' ? { content: reply } : { tool_calls: reply.map((call, index) => ({
    index, id: `call_${bodies.length}_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
  })) };
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { projectTaskCompletion } = await import('../api/taskOutcome');
const check = (verification = true, argument = 'verify.cjs'): ToolCall[] => [{ name: 'exec_command', arguments: { cmd: 'node', args: [argument], verification } }];
const write: ToolCall[] = [{ name: 'write_file', arguments: { path: 'sum.cjs', content: 'exports.sum = (left, right) => left + right;' } }];
const options = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto' as const, maxIterations: 1, autoVerifyAfterEdits: true, workspacePath: 'D:/fixture/closure' };
const reset = () => {
  files.clear();
  bodies.length = 0; executions.length = 0; blocked = false; changed = false;
  launcherUnavailable = false; exitCodes = [];
};

reset();
replies = [check(), '验证已经通过'];
const passed = await runAgent('检查已有代码', options);
assert.equal(passed.budgetExhausted, false, '最后一轮的真实验证通过后仍应允许最终答复');
assert.equal(projectTaskCompletion(passed, passed.toolCalls, passed.verification).status, 'done');
assert.equal(bodies.length, 2);

reset();
exitCodes = [1, 0];
replies = [check(), write, check(), '已修复并复验通过'];
const repaired = await runAgent('修复并验证', options);
assert.equal(repaired.verification?.status, 'passed');
assert.equal(repaired.budgetExhausted, false);
assert.equal(executions.length, 2);
assert.match(JSON.stringify(bodies[1]), /verification_failed/, '错误证据必须在下一请求立即交给模型');
assert.match(JSON.stringify(bodies), /completion_phase/, '边界后进入受限收尾而非普通无限执行');
assert.deepEqual(bodies[1].messages.filter((message: any) => message.role === 'tool').map((message: any) => message.tool_call_id), ['call_1_0']);

reset();
exitCodes = [1, 0];
replies = [check(false), write, check(false), check(), '普通命令已恢复且项目已复验'];
const commandRepaired = await runAgent('修复命令并验证', options);
assert.equal(commandRepaired.commandIncomplete, undefined);
assert.equal(commandRepaired.verification?.status, 'passed');
assert.equal(commandRepaired.budgetExhausted, false);
assert.match(JSON.stringify(bodies[1]), /command_failure_recovery_required/);

reset();
// The original check keeps failing even when the platform retries it after another check passed.
exitCodes = [1, 0, 1, 0];
replies = [check(), check(true, 'unrelated.cjs'), '完成', '无法解决', '仍未解决'];
const unresolved = await runAgent('验证失败不能掩盖', options);
assert.deepEqual(executions.map((call: any) => call.args[0]), ['verify.cjs', 'unrelated.cjs', 'verify.cjs', 'unrelated.cjs']);
assert.equal(unresolved.verification?.status, 'failed');
assert.equal(projectTaskCompletion(unresolved, unresolved.toolCalls).status, 'pending');

reset();
blocked = true;
replies = [check(), '权限拒绝，不能继续'];
const denied = await runAgent('检查权限边界', options);
assert.equal(executions.length, 1, '不能自动重放权限拒绝的命令');
assert.doesNotMatch(JSON.stringify(bodies), /verification_failed|command_failure_recovery_required/);
assert.notEqual(projectTaskCompletion(denied, denied.toolCalls).status, 'done');

reset();
changed = true;
// 第14次是既有无工具总结阶段；夹具必须返回正文，不能在禁用工具的请求里继续伪造工具调用。
replies = [...Array.from({ length: 13 }, () => check()), '执行已达到上限，文件尚未验证。'];
const capped = await runAgent('检查会修改工作区的命令', options);
assert.equal(capped.verification?.status, 'not-run');
assert.equal(capped.budgetExhausted, true);
assert.equal(executions.length, 13, '收尾最多使用原有12轮额外预算');
assert.equal(bodies.length, 14, '硬上限后只允许无工具总结');
assert.equal(projectTaskCompletion(capped, capped.toolCalls).status, 'pending');
console.log('PASS: bounded agent completion, immediate repair, exact revalidation and blocked recovery');

reset();
launcherUnavailable = true;
const npm = (cmd: string, verification = true): ToolCall[] => [{ name: 'exec_command', arguments: { cmd, args: ['test'], verification } }];
replies = [npm('npm'), npm('npm.cmd'), '执行入口已恢复，项目验证通过'];
const activityStore = createActivityStore();
const run = activityStore.begin('environment', options.workspacePath);
const environmentRepaired = await runAgent('检查项目并在需要时恢复执行入口', { ...options,
  onToolStart: call => run.toolStarted(call), onToolCall: (call, outcome) => run.toolFinished(call, outcome),
});
assert.deepEqual(executions.map((call: any) => call.cmd), ['npm', 'npm.cmd']);
assert.match(JSON.stringify(bodies[1]), /verification_execution_recovery_required/);
assert.equal(environmentRepaired.verification?.status, 'passed');
assert.equal(environmentRepaired.verification?.checks?.length, 1);
assert.equal(projectTaskCompletion(environmentRepaired, environmentRepaired.toolCalls).status, 'done');
const recoveredArtifacts = collectTaskArtifacts({ activity: activityStore.get('environment'), verification: environmentRepaired.verification });
assert.equal(taskResultPresentation({ t: 'text', artifacts: recoveredArtifacts, verification: environmentRepaired.verification }).warning, '',
  '已恢复的入口失败不应在最终成果中继续显示红色失败告警');
assert.equal(activityStore.get('environment')?.entries.find(entry => entry.status === 'failed')?.commandEvidence?.recovered, true);

reset();
launcherUnavailable = true;
replies = [npm('npm', false), npm('npm.cmd', false), '命令实际执行完成'];
const ordinaryEnvironment = await runAgent('执行现有项目检查脚本', { ...options, autoVerifyAfterEdits: false });
assert.equal(ordinaryEnvironment.commandIncomplete, undefined);
assert.equal(ordinaryEnvironment.commandExecutionPending, undefined);
assert.equal(projectTaskCompletion(ordinaryEnvironment, ordinaryEnvironment.toolCalls).status, 'done',
  JSON.stringify({ outcome: ordinaryEnvironment, bodies: bodies.length }));

reset();
launcherUnavailable = true;
replies = [npm('npm'), '仍然没有可用环境'];
const unavailableEnvironment = await runAgent('验证现有项目', { ...options, maxIterations: 5 });
assert.equal(executions.length, 1, '恢复提示不能盲目重放命令');
assert.equal(unavailableEnvironment.verification?.status, 'not-run');
assert.equal(unavailableEnvironment.verification?.failureKind, 'environment');
assert.equal(projectTaskCompletion(unavailableEnvironment, unavailableEnvironment.toolCalls).status, 'pending');
assert.equal(bodies.filter(body => JSON.stringify(body.messages.at(-1)).includes('verification_execution_recovery_required')).length, 2,
  '执行环境恢复提示最多两轮');

reset();
exitCodes = [1];
replies = [[{ name: 'exec_command', arguments: { cmd: 'rg', args: ['missing', '.'] } }], '没有匹配内容，项目阅读完成'];
const noMatches = await runAgent('查询项目中的可选标记', { ...options, maxIterations: 2, autoVerifyAfterEdits: false });
assert.equal(noMatches.commandIncomplete, undefined);
assert.equal(projectTaskCompletion(noMatches, noMatches.toolCalls).status, 'done');
assert.doesNotMatch(JSON.stringify(bodies), /command_failure_recovery_required/);
console.log('PASS: environment recovery, clean final artifacts, bounded unavailable checks and no-match searches');

reset();
launcherUnavailable = true;
replies = [[{ name: 'exec_command', arguments: { cmd: 'type', args: ['README.md'] } }],
  '读取失败但任务完成。', [{ name: 'read_file', arguments: { path: 'README.md' } }],
  '已完整读取项目说明，完成项目理解。'];
const reading = await runAgent('阅读项目说明并解释用途', { ...options, maxIterations: 5, sessionId: 'read-recovery-fixture' });
assert.equal(executions.length, 1, '读取恢复不应盲目重放不兼容的终端指令');
assert.equal(reading.commandIncomplete, undefined);
assert.equal(reading.verification, undefined, '未启动的只读指令不得凭空制造项目变更或验证债务');
assert.deepEqual(reading.continuationState?.commands, []);
assert.equal(projectTaskCompletion(reading, reading.toolCalls).status, 'done');
console.log('PASS: failed read invocation → automatic full-file recovery → successful read-only task with continuation');
