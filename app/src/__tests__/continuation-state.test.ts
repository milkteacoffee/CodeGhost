import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createContinuationTracker, selectContinuation } from '../api/continuationState';
import { prepareSessionTurn } from '../api/sessionTurn';
import { taskOutcome, projectTaskCompletion } from '../api/taskOutcome';
import { messageMemoryRecords, workingStateRecords } from '../api/sessionMemory';
import { sessionTurnFixture } from './sessionTurnFixture';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { AgentRunResult } from '../api/agentTypes';

const base: AgentRunResult = { text: '全部完成', thinking: '', providerId: 'qwen', model: 'fixture', usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
const mcpTracker = createContinuationTracker('mcp-failure', 'D:/fixture');
const failedMcp = { name: 'mcp_call_tool', arguments: { server_id: 'fixture', tool_name: 'lookup', arguments: { id: 1 } } };
mcpTracker.observe(failedMcp, { success: false, error: 'isError', result: { isError: true } }, false);
const mcpResumed = createContinuationTracker('mcp-failure', 'D:/fixture', mcpTracker.finish({ ...base, planIncomplete: true }).continuationState);
assert.equal(taskOutcome(mcpResumed.finish(base)).incomplete, true);
mcpResumed.observe({ ...failedMcp, arguments: { ...failedMcp.arguments, arguments: { id: 2 } } }, { success: true }, false);
assert.equal(taskOutcome(mcpResumed.finish(base)).incomplete, true, '不同目标的成功不能解除原失败');
mcpResumed.observe(failedMcp, { success: true }, false);
assert.equal(taskOutcome(mcpResumed.finish(base)).incomplete, false);
const session = { ...sessionTurnFixture(), id: 'continuation', workspacePath: 'D:/fixture', messages: [], turnCount: 0 };
const workspaceChanges = { paths: [], total: 0, complete: true };
const failure = { success: false, result: { success: false, exit_code: 1, workspace_changes: workspaceChanges }, error: 'assertion failed' };
const success = { success: true, result: { success: true, exit_code: 0, workspace_changes: workspaceChanges } };
const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['verify.cjs'] } };
const initial = createContinuationTracker(session.id, session.workspacePath);
initial.observe(command, failure, false);
const first = initial.finish({ ...base, commandIncomplete: true });
const saved = JSON.parse(JSON.stringify({ ...session, continuationState: first.continuationState }));
const next = await prepareSessionTurn({ text: '继续' }, { session: saved, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
const resumed = await prepareSessionTurn({ text: '/resume', contextMode: 'current-task' }, { session: saved, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
assert.equal(resumed.continuationState?.taskId, first.continuationState?.taskId, '/resume 在单任务上下文模式也不得清除旧债务');
const pending = createContinuationTracker(session.id, session.workspacePath, next.continuationState);
const carriedCommandFailure = pending.finish(base);
assert.equal(carriedCommandFailure.commandIncomplete, true, '续做必须保留未解决命令的身份与警告');
assert.match(projectTaskCompletion(carriedCommandFailure, 1).badge[1], /指令警告/, '普通命令告警不再冒充整轮验证失败');
assert.deepEqual(carriedCommandFailure.continuationState?.commands, first.continuationState?.commands);
pending.observe({ ...command, arguments: { cmd: 'node', args: ['other.cjs'] } }, success, false);
assert.equal(pending.finish(base).commandIncomplete, true);
pending.observe(command, success, false);
assert.equal(taskOutcome(pending.finish(base)).incomplete, false);
assert.equal(selectContinuation(saved, '新任务：写一个函数'), undefined);
assert.equal(selectContinuation(saved, '继续修复上述问题，并验证结果')?.taskId, first.continuationState?.taskId);
assert.equal(selectContinuation(saved, '继续开发一个新项目'), undefined);
assert.equal(selectContinuation({ ...saved, continuationState: null }, '继续'), undefined);
assert.throws(() => createContinuationTracker('other', session.workspacePath, next.continuationState), /会话或工作区/);
assert.throws(() => createContinuationTracker(session.id, 'D:/other', next.continuationState), /会话或工作区/);

const edits = createContinuationTracker(session.id, session.workspacePath);
const edit = { name: 'replace_text', arguments: { path: 'src/a.ts' } };
edits.observe(edit, failure, false);
const editsNext = createContinuationTracker(session.id, session.workspacePath, edits.finish(base).continuationState);
editsNext.observe({ name: 'read_file', arguments: { path: 'src/a.ts' } }, success, false);
assert.equal(editsNext.finish(base).editIncomplete, true);
editsNext.observe(edit, success, false);
assert.equal(editsNext.finish(base).editIncomplete, undefined);

const checks = createContinuationTracker(session.id, session.workspacePath);
checks.observe(command, failure, true);
checks.observe({ ...command, arguments: { cmd: 'node', args: ['second.cjs'] } }, failure, true);
const checksNext = createContinuationTracker(session.id, session.workspacePath, checks.finish(base).continuationState);
checksNext.observe(command, success, true);
assert.equal(checksNext.finish(base).verification?.status, 'failed');
checksNext.observe({ ...command, arguments: { cmd: 'node', args: ['second.cjs'] } }, success, true);
assert.equal(checksNext.finish(base).verification?.status, 'passed');
const mergedChecks = checksNext.finish({ ...base, verification: { status: 'passed', attempts: 1, command: 'node second.cjs' } });
assert.equal(mergedChecks.verification?.checks?.length, 2, '本轮结果不能覆盖跨轮检查集合');
assert.equal(mergedChecks.verification?.attempts, 4);
const thirdChecks = createContinuationTracker(session.id, session.workspacePath, mergedChecks.continuationState);
thirdChecks.observe(edit, success, false, true);
thirdChecks.observe(command, success, true);
assert.equal(thirdChecks.finish(base).verification?.status, 'not-run', '再次编辑后两个旧检查都必须重跑');
const selfChangingCheck = createContinuationTracker(session.id, session.workspacePath);
selfChangingCheck.observe(command, success, true, true);
assert.equal(selfChangingCheck.snapshot().verification?.status, 'not-run', '自修改检查实时持久化时不得保留通过');
const selfChangingNext = createContinuationTracker(session.id, session.workspacePath, selfChangingCheck.snapshot());
assert.equal(taskOutcome(selfChangingNext.finish(base)).incomplete, true);
selfChangingNext.observe(command, success, true, false);
assert.equal(taskOutcome(selfChangingNext.finish(base)).incomplete, false);
const delegated = createContinuationTracker(session.id, session.workspacePath);
const subTask = { id: 'inspect', title: '检查', instruction: '读取项目配置', workspacePath: session.workspacePath, status: 'failed' as const };
delegated.subAgent(subTask);
const delegatedNext = createContinuationTracker(session.id, session.workspacePath, JSON.parse(JSON.stringify(delegated.snapshot())));
assert.equal(taskOutcome(delegatedNext.finish(base)).incomplete, true, '中断前保存的子任务失败不能丢失');
delegatedNext.subAgent({ ...subTask, instruction: '其他工作', status: 'completed', result: { ...base, toolCalls: 1, successfulToolCalls: 1 } });
assert.equal(taskOutcome(delegatedNext.finish(base)).incomplete, true, '不同任务不能清除旧失败');
delegatedNext.subAgent({ ...subTask, status: 'completed', result: { ...base, toolCalls: 1, successfulToolCalls: 1 } });
assert.equal(taskOutcome(delegatedNext.finish(base)).incomplete, false, '同身份子任务真实成功后可恢复');
const plan = { planId: 'original', status: 'interrupted' as const, summary: '旧计划', steps: [{ id: 'one', text: '修复', s: 'doing' as const, failureReason: '验收失败' }] };
const old = { ...session, messages: [{ t: 'plan' as const, plan }, ...Array.from({ length: 30 }, () => ({ t: 'text' as const, text: '普通消息' }))], turnCount: 200 };
const compacted = await prepareSessionTurn({ text: '继续' }, { session: old, providerId: 'qwen', model: 'fixture' }, { persist: () => {}, compact: async () => ({ text: '摘要不包含计划', degraded: false }) as any });
assert.equal(compacted.continuationState?.plan?.planId, 'original');
assert.match(messageMemoryRecords({ t: 'plan', plan }).join('\n'), /验收失败/);
const plans = createContinuationTracker(session.id, session.workspacePath, compacted.continuationState);
plans.plan({ ...plan, planId: 'unrelated', status: 'done', steps: [{ ...plan.steps[0], s: 'done' }] });
assert.equal(plans.finish(base).planIncomplete, true);
plans.plan({ ...plan, status: 'done', steps: [{ ...plan.steps[0], s: 'done' }] });
assert.equal(plans.finish(base).planIncomplete, undefined);
assert.doesNotMatch(workingStateRecords([{ t: 'tools', rows: [{ icon: 'read', path: 'missing.ts', text: '失败' }] }]).join('\n'), /最近改动/);
const verifiedSeed = mergedChecks.continuationState!;
for (const mutated of [false, true]) {
  const dispatched = createContinuationTracker(session.id, session.workspacePath, verifiedSeed);
  dispatched.observe({ name: 'dispatch_subagents', arguments: { tasks: [{ id: 'revise', paths: mutated ? ['src/a.ts'] : undefined }] } },
    { success: true, result: { mutatedTasks: mutated ? ['revise'] : [], tasks: [{ status: 'completed', delivery: { changedPaths: mutated ? ['src/a.ts'] : [] } }] } }, false, mutated);
  const dispatchedResult = dispatched.finish({ ...base, verification: { status: mutated ? 'not-run' : 'passed' } });
  assert.equal(dispatchedResult.verification?.status, mutated ? 'not-run' : 'passed', '成功写子任务不能借旧检查通过，只读分发不使检查失效');
  assert.equal(dispatched.snapshot().verification?.status, mutated ? 'not-run' : 'passed', '实时续做快照与最终检查状态一致');
  assert.equal(taskOutcome(dispatchedResult).incomplete, mutated);
  if (mutated) {
    dispatched.observe(command, success, true);
    assert.equal(dispatched.finish(base).verification?.status, 'not-run', '子任务回带后原来的两项检查都要复验');
    dispatched.observe({ ...command, arguments: { cmd: 'node', args: ['second.cjs'] } }, success, true);
    assert.equal(taskOutcome(dispatched.finish(base)).incomplete, false);
  }
}
console.log('PASS 跨轮命令/编辑/多验证对应恢复、任务隔离、原计划身份、压缩保留、写子任务复验');

const storage = new Map<string, string>();
let commandFails = true;
const hostVersion = { fingerprint: 'a'.repeat(64), runtimeId: 'b'.repeat(64), environmentFingerprint: 'c'.repeat(64),
  mutationRevision: 'd'.repeat(64), files: 1, capturedAt: 1, scope: 'non-ignored-workspace' };
const invoke = createPersistentKvFixture(async (name: string) => {
  if (name === 'get_api_key') return 'fixture-key';
  if (name === 'workspace_code_version') return hostVersion;
  if (name === 'path_exists') return { success: true, data: false };
  if (name === 'exec_command') return { success: !commandFails, exit_code: commandFails ? 1 : 0, stdout: '', stderr: '',
    workspace_changes: { ...workspaceChanges, code_version: hostVersion } };
  return null;
});
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }, window: { dispatchEvent: () => true, __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const { runAgent } = await import('../api/agent');
const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
const { saveAgentSettings, getAgentSettings } = await import('../api/agentSettings');
saveProviderOverride('qwen', { enabled: true, models: ['fixture'] });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: true, hooks: [{ id: 'completion', name: 'completion', event: 'task_complete', enabled: true, command: 'completion-hook', timeoutSeconds: 1, failurePolicy: 'continue' }] });
let sendCommand = true;
const hooks: string[] = [];
globalThis.fetch = async () => {
  const delta = sendCommand ? { tool_calls: [{ index: 0, id: 'exec-1', type: 'function', function: { name: 'exec_command', arguments: JSON.stringify({ ...command.arguments, verification: true }) } }] } : { content: '全部完成' };
  sendCommand = false;
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};
const options = { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', mode: 'fullauto' as const, maxIterations: 4, sessionId: session.id, workspacePath: session.workspacePath, onHook: (hook: any) => hooks.push(hook.hookName) };
const failed = await runAgent('运行检查', options);
assert.equal(failed.verification?.status, 'failed', '自定义检查应显式标记为验证，而非普通命令');
const prepared = await prepareSessionTurn({ text: '继续' }, { session: { ...session, continuationState: failed.continuationState }, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
const continued = await runAgent('继续', { ...options, continuationState: prepared.continuationState });
assert.equal(continued.toolCalls, 0);
assert.equal(projectTaskCompletion(continued, 0).status, 'pending');
assert.equal(continued.verification?.status, 'failed', '明确标记的自定义检查失败跨轮保留');
assert.equal(hooks.includes('completion'), false, '失败跨轮不得触发完成Hook');
commandFails = false; sendCommand = true;
const recovered = await runAgent('继续', { ...options, continuationState: continued.continuationState });
assert.equal(taskOutcome(recovered).incomplete, false, JSON.stringify(recovered));
assert.equal(hooks.filter(name => name === 'completion').length, 1, '恢复后完成Hook只触发一次');
console.log('PASS 生产runAgent两轮失败→零工具续做保持未完成/阻断Hook→相同命令恢复完成（离线模型与原生桥夹具）');

// 自然续做：长句续做短语必须继承旧债务，不得因文本判断整批丢弃；新任务/新项目必须隔离。
const naturalSession = { ...session, continuationState: first.continuationState };
assert.equal(selectContinuation(naturalSession, '继续修复上述问题').commands.length, 1, '长句续做继承旧命令债务');
const naturalPrepared = await prepareSessionTurn({ text: '继续修复上述问题' }, { session: naturalSession, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
assert.equal(naturalPrepared.continuationState?.commands.length, 1, 'prepareSessionTurn 长句续做保留旧债务');
assert.equal(selectContinuation({ ...session, continuationState: first.continuationState }, '新任务：另写一个函数'), undefined);
assert.equal(selectContinuation({ ...session, continuationState: first.continuationState }, '继续开发一个新项目'), undefined);
console.log('PASS 自然续做长句识别与旧债务继承、新任务/新项目隔离');

// 整批子任务分发失败：调度开始前/整批失败时按分发规格哈希登记身份债务；
// 异常重启后同规格成功分发才解除；不同规格成功保守保留；整批 success 不得掩盖内部子任务 failed。
const dispatchSpec = [{ id: 't1', title: '修复登录', instruction: '修复登录', paths: ['src/login.ts'], workspacePath: session.workspacePath }];
const dispatchTracker = createContinuationTracker(session.id, session.workspacePath);
dispatchTracker.observe({ name: 'dispatch_subagents', arguments: { value: dispatchSpec } } as any, { success: false, error: '分发解析失败' } as any);
assert.equal(taskOutcome(dispatchTracker.finish(base)).incomplete, true, '整批分发失败需续做');
assert.equal((dispatchTracker.snapshot().dispatchFailures || []).length, 1, '分发失败登记身份债务');
assert.equal((dispatchTracker.finish(base).continuationState?.unresolved || []).some(message => message.startsWith('[dispatch-debt]')), true, '分发失败进入未解决证据');
const afterDispatch = dispatchTracker.finish(base).continuationState!;
// 同规格成功分发解除旧债务
const redispatch = createContinuationTracker(session.id, session.workspacePath, afterDispatch);
redispatch.observe({ name: 'dispatch_subagents', arguments: { value: dispatchSpec } } as any, { success: true, result: { tasks: [{ id: 't1', title: '修复登录', instruction: '修复登录', status: 'completed', paths: ['src/login.ts'], workspacePath: session.workspacePath, result: { ...base, toolCalls: 1, successfulToolCalls: 1 } }] } } as any);
assert.equal(taskOutcome(redispatch.finish(base)).incomplete, false, '同规格成功分发解除旧债务');
// 不同规格成功不解除旧债务（保守保留）
const otherTracker = createContinuationTracker(session.id, session.workspacePath, afterDispatch);
otherTracker.observe({ name: 'dispatch_subagents', arguments: { value: [{ id: 't2', title: '修复注册', instruction: '修复注册', paths: ['src/reg.ts'], workspacePath: session.workspacePath }] } } as any, { success: true, result: { tasks: [{ id: 't2', title: '修复注册', instruction: '修复注册', status: 'completed', paths: ['src/reg.ts'], workspacePath: session.workspacePath, result: { ...base, toolCalls: 1, successfulToolCalls: 1 } }] } } as any);
assert.equal(taskOutcome(otherTracker.finish(base)).incomplete, true, '不同规格成功不能清除旧分发债务');
// 同规格 success 但内部子任务仍有 failed：整批 success 不得消除真实子任务债务
const mixedTracker = createContinuationTracker(session.id, session.workspacePath, afterDispatch);
mixedTracker.observe({ name: 'dispatch_subagents', arguments: { value: dispatchSpec } } as any, { success: true, result: { tasks: [{ id: 't1', title: '修复登录', instruction: '修复登录', status: 'failed', error: '子任务失败', paths: ['src/login.ts'], workspacePath: session.workspacePath, result: { ...base, toolCalls: 1, successfulToolCalls: 1 } }] } } as any);
// 生产路径：逐子任务成败由 onSubAgentUpdate → subAgent 记录，与分发结果不重复记账
mixedTracker.subAgent({ id: 't1', title: '修复登录', instruction: '修复登录', status: 'failed', error: '子任务失败', paths: ['src/login.ts'], workspacePath: session.workspacePath, result: { ...base, toolCalls: 1, successfulToolCalls: 1 } } as any);
assert.equal(taskOutcome(mixedTracker.finish(base)).incomplete, true, '整批成功但子任务 failed 仍需续做真实子任务债务');
console.log('PASS 整批分发失败债务登记、同规格解除、不同规格保守未完成、整批成功不掩子任务失败');
const observationEnv = { ...process.env };
delete observationEnv.NODE_TEST_CONTEXT; // 子测试必须实际注册执行，不能继承父测试进程的 runner 标记而被跳过。
const observation = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/continuation-verification.test.mjs',
  'scripts/sub-agent-verification-gate.test.mjs'], {
  encoding: 'utf8', timeout: 30_000, env: observationEnv,
});
assert.equal(observation.status, 0, observation.stdout + observation.stderr);
console.log('PASS 续做与隔离候选验证门的47项观察/权限/取消专项（显式夹具，非真实Provider）');
