import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { createVerificationState } from '../api/verificationState';
import { cloneVerification, taskOutcome } from '../api/taskOutcome';

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
const command = (args: string[], cwd?: string) => ({ name: 'exec_command', arguments: { cmd: 'npm', args, cwd } });
const ledger = createVerificationState('D:/Demo');
assert.equal(ledger.snapshot(0), undefined);
ledger.observe(command(['test']), { status: 'failed', exitCode: 1, failedTests: ['auth rejects invalid token'] }, 0);
let state = ledger.observe(command(['run', 'typecheck']), { status: 'passed', exitCode: 0 }, 0).verification;
assert.equal(state.status, 'failed');
assert.equal(state.command, 'npm test');
assert.equal(state.checks?.length, 2);
assert.equal(taskOutcome({ rejectedCalls: 0, verification: state }).incomplete, true);
state = ledger.invalidate(1);
assert.deepEqual(state.checks?.map(check => check.status), ['failed', 'not-run']);
state = ledger.observe(command(['test'], '.'), { status: 'passed', exitCode: 0 }, 1).verification;
assert.equal(state.status, 'not-run', 'Passing a repaired test cannot validate stale typecheck');
state = ledger.observe(command(['run', 'typecheck'], 'D:\\Demo'), { status: 'passed', exitCode: 0 }, 1).verification;
assert.equal(state.status, 'passed');
assert.equal(state.attempts, 4);
const cloned = cloneVerification(state);
cloned.checks![0].args!.push('changed');
assert.deepEqual(state.checks![0].args, ['test']);

const directories = createVerificationState('D:/Demo');
directories.observe(command(['test'], 'packages/a'), { status: 'failed' }, 0);
assert.equal(directories.observe(command(['test'], 'packages/b'), { status: 'passed' }, 0).verification.status, 'failed');
assert.equal(directories.observe(command(['test'], './packages/a/.'), { status: 'passed' }, 0).verification.status, 'passed');
const nativeDirectories = createVerificationState(String.raw`\\?\D:\Demo`);
nativeDirectories.observe(command(['test']), { status: 'failed' }, 0);
assert.equal(nativeDirectories.snapshot(0)?.checks?.[0].cwd, String.raw`\\?\D:\Demo`, 'Replay preserves the actual native directory; normalization is for identity only');
assert.equal(nativeDirectories.observe(command(['test'], 'd:/demo'), { status: 'passed' }, 0).verification.status, 'passed');
assert.equal(nativeDirectories.snapshot(0)?.checks?.length, 1, 'Windows native prefix and normal paths identify the same check');
const networkDirectories = createVerificationState(String.raw`\\?\UNC\Server\Share\Demo`);
networkDirectories.observe(command(['test'], 'packages/a'), { status: 'failed' }, 0);
assert.equal(networkDirectories.observe(command(['test'], '//server/share/demo/packages/a'), { status: 'passed' }, 0).verification.status, 'passed');
const argv = createVerificationState();
argv.observe(command(['run', 'test unit']), { status: 'failed' }, 0);
assert.equal(argv.observe(command(['run', 'test', 'unit']), { status: 'passed' }, 0).verification.status, 'failed');
const launch = createVerificationState('D:/Demo');
assert.equal(launch.requireExecution(0).status, 'not-run');
launch.observe(command(['test']), { status: 'passed' }, 0);
assert.equal(launch.requireExecution(0).status, 'not-run', 'An unconfirmed attempt is not successful verification');
assert.equal(launch.snapshot(0)?.checks?.[0].status, 'passed', 'Launch errors do not invalidate already executed evidence');
const restoredLaunch = createVerificationState('D:/Demo', JSON.parse(JSON.stringify(launch.snapshot(0))));
assert.equal(restoredLaunch.snapshot(0)?.status, 'not-run', '跨轮恢复不得把缺少执行结果的检查变成通过');
assert.equal(launch.observe(command(['run', 'check']), { status: 'passed' }, 0).verification.status, 'passed');

let failed = true;
let commandEdits = false;
let incompleteScan = false;
let remainingScriptFailures = 1;
let codeRevision = 0;
const fixtureVersion = () => ({ runtimeId: 'a'.repeat(64), environmentFingerprint: 'b'.repeat(64), mutationRevision: 'c'.repeat(64),
  fingerprint: codeRevision.toString(16).padStart(64, '0'), files: 1, capturedAt: 1, scope: 'non-ignored-workspace' });
const invocations: Array<Record<string, any>> = [];
const isolationCalls: string[] = [];
const invoke = async (name: string, args?: Record<string, any>) => {
  if (name === 'get_api_key') return 'test-key';
  if (name === 'workspace_code_version') return fixtureVersion();
  if (name === 'create_checkpoint') return { runId: args?.runId, createdAt: new Date().toISOString(),
    label: args?.label, fileCount: args?.paths.length, paths: args?.paths, totalBytes: 0 };
  if (name === 'refactor_operation') {
    isolationCalls.push(args?.request.operation);
    if (args?.request.operation === 'begin_isolation') return { id: 'verified-isolation', path: 'D:/fixture-isolated', paths: args.request.paths, status: 'running' };
    if (args?.request.operation === 'inspect_isolation') return { commits: 0, elapsedMs: 1 };
    if (args?.request.operation === 'review_isolated_candidate') return { candidateDigest: 'a'.repeat(64), files: [
      { path: 'auth.ts', status: 'modified', staged: false, unstaged: true }], skipped: [], additions: 1, deletions: 1,
      content: 'diff --git a/auth.ts b/auth.ts\n--- a/auth.ts\n+++ b/auth.ts\n@@ -1 +1 @@\n-export const value = true;\n+export const value = false;' };
    if (args?.request.operation === 'finish_isolated_candidate') {
      assert.equal(args.request.expected_patch_digest, 'a'.repeat(64));
      return { id: 'verified-isolation', status: 'integrated', cleaned: false,
        batch: { id: 'verified-merge', label: '回带', status: 'committed', changed: ['auth.ts'], reverted: [], conflicts: [] } };
    }
    if (args?.request.operation === 'complete_isolation_integration') return { id: 'verified-isolation', status: 'committed', cleaned: false };
    if (args?.request.operation === 'cleanup_verified_integration') return { id: 'verified-isolation', status: 'merged', cleaned: true };
    throw new Error('Unexpected isolation operation: ' + args?.request.operation);
  }
  if (name === 'path_exists') return { success: true, data: false };
  if (name === 'replace_text') { failed = false; codeRevision++; return { success: true, data: 1, changed: true }; }
  if (name === 'discover_project_checks') return [{ label: 'tests', cmd: 'npm', args: ['test'] }];
  if (name === 'discover_project_check_report') return { checks: [
    { label: 'tests', cmd: 'npm', args: ['test'], source: 'fixture manifest' },
    { label: 'types', cmd: 'npm', args: ['run', 'typecheck'], source: 'fixture manifest' },
  ], unavailable: [] };
  if (name === 'exec_command') {
    if (args?.cwd === 'missing' || args?.cwd?.endsWith('/missing')) throw new Error('Working directory does not exist');
    assert.equal(args?.trackWorkspaceChanges, true, 'Agent commands opt into native file observations');
    const script = args?.args[0];
    const edits = commandEdits && ['edit.mjs', 'failed-edit.mjs', 'fix-check.mjs', '-e'].includes(script);
    if (edits) { commandEdits = false; codeRevision++; }
    const success = !(script === 'failed-edit.mjs' && remainingScriptFailures-- > 0) && (script !== 'test' || !failed);
    invocations.push({ ...args, fixtureRevision: codeRevision, fixtureSuccess: success });
    return { success, exit_code: success ? 0 : 1, stdout: success ? 'passed' : 'FAIL auth.test.ts > invalid token', stderr: '',
      workspace_changes: { paths: edits ? ['auth.ts'] : [], total: edits ? 1 : 0, complete: !incompleteScan,
        ...(!edits && !incompleteScan ? { code_version: fixtureVersion() } : {}) } };
  }
  throw new Error(`Unexpected invoke: ${name}`);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const tool = (name: string, args: Record<string, unknown>) => '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';
const testCall = tool('exec_command', { cmd: 'npm', args: ['test'] });
const typeCall = tool('exec_command', { cmd: 'npm', args: ['run', 'typecheck'] });
let replies = [testCall, typeCall, '所有工作已经完成。'];
const requests: string[] = [];
let cursor = 0;
let childReplies: string[] | undefined;
let childCursor = 0;
let independentReviews = 0;
globalThis.fetch = async (_input, init) => {
  requests.push(String(init?.body));
  const body = JSON.parse(String(init?.body));
  const review = body.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.includes('你是独立审查子 Agent。只读复查'));
  const child = body.messages.some((message: { role: string; content?: string }) => message.role === 'system' && message.content?.includes('你是受限子Agent'));
  const content = review ? (independentReviews++, '未发现问题') : child && childReplies ? childReplies[childCursor++] : replies[Math.min(cursor++, replies.length - 1)];
  assert.notEqual(content, undefined, '子任务不得追加模型请求');
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(content) }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { isVerificationCommand } = await import('../api/agent');
const generatedSource = "require('fs').writeFileSync('auth.ts', 'export const valid = x => /ok/.test(x); // node:assert');";
assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node', args: ['-e', generatedSource] } }), false,
  'Test-like source text inside an editing script is not an executed project check');
assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node', args: ['--check', 'auth.ts'] } }), true);
assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node', args: ['-e', "require('node:assert').equal(1, 1)"], verification: true } }), true);
const options = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto' as const,
  workspacePath: 'D:/Demo', maxIterations: 12 };
const incomplete = await runAgent('检查并修复项目', { ...options, autoVerifyAfterEdits: false });
assert.equal(incomplete.verification?.status, 'failed');
assert.equal(incomplete.verification?.command, 'npm test');
assert.equal(taskOutcome(incomplete).incomplete, true);

cursor = 0;
requests.length = 0;
replies = [testCall, typeCall, '所有工作已经完成。',
  tool('replace_text', { path: 'auth.ts', old_text: 'false', new_text: 'true' }), testCall,
  '修复完成。', typeCall, '修复和检查都已完成。'];
const repairedStart = invocations.length;
const repaired = await runAgent('检查并修复项目', { ...options, autoVerifyAfterEdits: true });
assert(requests.some(request => request.includes('<verification_failed>') && request.includes('invalid token')),
  'A failure before editing still requires repair even after unrelated success');
// 夹具提供原生合同与代码版本后，平台可以直接补跑；验证实际重跑，而不依赖旧版模型提示文案。
const repairedCommands = invocations.slice(repairedStart);
for (const args of [['test'], ['run', 'typecheck']]) {
  const matches = repairedCommands.filter(call => JSON.stringify(call.args) === JSON.stringify(args));
  assert(matches.some(call => call.fixtureRevision < codeRevision));
  assert(matches.some(call => call.fixtureRevision === codeRevision && call.fixtureSuccess));
}
assert.equal(repaired.verification?.status, 'passed');
assert.equal(repaired.verification?.checks?.length, 2);
assert.equal(repaired.verification?.attempts, repairedCommands.filter(call => isVerificationCommand({ name: 'exec_command', arguments: call })).length);
assert.equal(taskOutcome(repaired).incomplete, false);
cursor = 0;
replies = [tool('exec_command', { cmd: 'npm', args: ['test'], cwd: 'missing' }), testCall, '检查完成。'];
const corrected = await runAgent('运行项目检查', { ...options, autoVerifyAfterEdits: true });
assert.equal(corrected.verification?.status, 'passed', 'Correcting a launch directory must not leave an impossible check');
assert.equal(corrected.verification?.attempts, 1, 'Only commands with native execution results count as attempts');
assert.equal(corrected.verification?.checks?.length, 1);

const scriptCall = (name: string, verification = false) => tool('exec_command', { cmd: 'node', args: [name], verification });
cursor = 0; commandEdits = true;
replies = [testCall, typeCall, scriptCall('failed-edit.mjs'), '修改完成。'];
const stale = await runAgent('通过脚本修复项目', { ...options, autoVerifyAfterEdits: false });
assert.equal(stale.verification?.status, 'not-run', 'A failed script may leave edits; previous passes must expire');
assert.deepEqual(stale.verification?.checks?.map(check => check.status), ['not-run', 'not-run']);
assert.equal(taskOutcome(stale).incomplete, true);

cursor = 0; commandEdits = true; requests.length = 0; remainingScriptFailures = 1;
const repairStart = invocations.length;
replies = [testCall, typeCall, scriptCall('failed-edit.mjs'), '修改完成。', scriptCall('failed-edit.mjs'), '命令已恢复。', testCall + '\n' + typeCall, '检查已复验。'];
const commandRepair = await runAgent('通过脚本修复项目', { ...options, autoVerifyAfterEdits: true });
const repairCommands = invocations.slice(repairStart);
for (const args of [['test'], ['run', 'typecheck']]) {
  assert(repairCommands.some(call => JSON.stringify(call.args) === JSON.stringify(args) && call.fixtureRevision === codeRevision && call.fixtureSuccess), '脚本改动后必须实际重跑相关检查');
}
assert.equal(commandRepair.verification?.status, 'passed');
assert.equal(commandRepair.verification?.checks?.length, 2, 'Non-check scripts do not become failed verification commands');
assert.equal(commandRepair.verification?.attempts, repairCommands.filter(call => isVerificationCommand({ name: 'exec_command', arguments: call })).length);

cursor = 0; commandEdits = true;
replies = [testCall, typeCall, tool('exec_command', { cmd: 'node', args: ['-e', generatedSource] }), testCall, typeCall, '修复和复验完成。'];
const inlineEdit = await runAgent('通过内联脚本修复项目', { ...options, autoVerifyAfterEdits: true });
assert.equal(inlineEdit.verification?.status, 'passed');
assert.equal(inlineEdit.verification?.checks?.length, 2, 'An inline writer never creates an extra replay requirement');

cursor = 0; requests.length = 0;
replies = [testCall, scriptCall('inspect.mjs'), '检查完成。'];
const unchanged = await runAgent('检查项目', { ...options, autoVerifyAfterEdits: true });
assert.equal(unchanged.verification?.status, 'passed');
assert.equal(unchanged.verification?.attempts, 1);
assert(!requests.some(request => request.includes('<verification_required>')), 'Commands with no file changes preserve prior checks');

cursor = 0; commandEdits = true;
replies = [testCall, scriptCall('fix-check.mjs', true), '检查完成。'];
const selfEdit = await runAgent('检查并格式化', { ...options, autoVerifyAfterEdits: false });
assert.deepEqual(selfEdit.verification?.checks?.map(check => check.status), ['not-run', 'not-run', 'not-run'], '写入检查必须重跑自身与两项固定项目检查；零退出码不能代替复验');
cursor = 0; commandEdits = true;
const stableStart = invocations.length;
replies = [testCall, scriptCall('fix-check.mjs', true), '检查完成。', scriptCall('fix-check.mjs', true) + '\n' + testCall, '复验完成。'];
const stable = await runAgent('检查并格式化', { ...options, autoVerifyAfterEdits: true });
assert.equal(stable.verification?.status, 'passed');
const stableCommands = invocations.slice(stableStart);
assert(stableCommands.every(call => isVerificationCommand({ name: 'exec_command', arguments: call }) || call.cmd === 'node' && call.args[0] === 'fix-check.mjs'));
assert.equal(stable.verification?.attempts, stableCommands.length);
assert.equal(stable.verification?.repairRounds, 0, 'A check with edits is pending, not a fictitious execution failure');

cursor = 0; incompleteScan = true;
replies = [testCall, '检查完成。'];
const unknown = await runAgent('检查大型项目', { ...options, autoVerifyAfterEdits: false });
assert.equal(unknown.verification?.status, 'not-run', 'Incomplete native scans cannot certify a stable verification result');
assert.equal(taskOutcome(unknown).incomplete, true);
console.log('verification state and real agent loop regressions: passed');

cursor = 0; incompleteScan = false; commandEdits = false;
replies = [testCall, typeCall, '检查通过。'];
const continuationOptions = { ...options, sessionId: 'verified-result-fixture', autoVerifyAfterEdits: false };
const verifiedResult = await runAgent('检查项目成果', continuationOptions);
assert.equal(verifiedResult.verification?.status, 'passed');
assert.equal(verifiedResult.verification?.checks?.length, 2);
const verifiedState = JSON.parse(JSON.stringify(verifiedResult.continuationState));
for (const change of ['replace', 'command', 'failed-command', 'self-changing-check']) {
  cursor = 0; incompleteScan = false; commandEdits = change !== 'replace'; remainingScriptFailures = 1;
  const mutation = change === 'replace' ? tool('replace_text', { path: 'auth.ts', old_text: 'true', new_text: 'false' })
    : scriptCall(change === 'failed-command' ? 'failed-edit.mjs' : change === 'self-changing-check' ? 'fix-check.mjs' : 'edit.mjs', change === 'self-changing-check');
  replies = [mutation, '已经修改完成，所有检查都通过。'];
  const edited = await runAgent('把结果提示改得更清楚一点', { ...continuationOptions, continuationState: verifiedState });
  assert.equal(edited.verification?.status, 'not-run', `${change}: 上一轮通过不能证明续改后的文件已经检查`);
  assert.equal(edited.continuationState?.verification?.status, 'not-run', `${change}: 持久续做证据也必须失效`);
  assert.equal(edited.continuationState?.taskId, verifiedState.taskId);
  assert.equal(taskOutcome(edited).incomplete, true, change);
}
console.log('PASS 已验证成果续改：文件、普通/失败命令、自修改检查均使跨轮通过证据失效');

cursor = 0; childCursor = 0; commandEdits = false; incompleteScan = false;
isolationCalls.length = 0;
childReplies = [tool('replace_text', { path: 'auth.ts', old_text: 'true', new_text: 'false' }), testCall, '隔离候选检查通过。'];
replies = [tool('dispatch_subagents', { tasks: [{ id: 'revise', title: '更新提示', instruction: '把结果提示改得更清楚一点', paths: ['auth.ts'] }] }), '已经回带并完成，所有检查通过。'];
const dispatchedTools: any[] = [];
const dispatchedStates: any[] = [];
const dispatched = await runAgent('把结果提示改得更清楚一点', { ...continuationOptions, continuationState: verifiedState,
  onToolCall: (call, result) => { if (call.name === 'dispatch_subagents') dispatchedTools.push(result); },
  onContinuationState: state => dispatchedStates.push(state),
});
childReplies = undefined;
assert.equal(independentReviews, 1);
for (const operation of ['begin_isolation', 'finish_isolated_candidate', 'complete_isolation_integration', 'cleanup_verified_integration']) {
  assert.equal(isolationCalls.filter(value => value === operation).length, 1, operation);
}
assert(isolationCalls.indexOf('review_isolated_candidate') < isolationCalls.indexOf('finish_isolated_candidate'));
assert(isolationCalls.indexOf('finish_isolated_candidate') < isolationCalls.indexOf('complete_isolation_integration'));
assert(isolationCalls.indexOf('complete_isolation_integration') < isolationCalls.indexOf('cleanup_verified_integration'));
assert.equal(childCursor, 3);
assert.equal(cursor, 2);
assert.equal(dispatchedTools[0]?.success, true, JSON.stringify(dispatchedTools));
assert.deepEqual(dispatchedTools[0]?.result.mutatedTasks, ['revise']);
assert.equal(dispatched.mutated, true);
assert.equal(dispatched.verification?.status, 'not-run', '成功隔离写回不能用子任务检查替代父项目原检查');
assert.equal(dispatched.continuationState?.verification?.status, 'not-run');
assert.equal(dispatchedStates.at(-1)?.verification?.status, 'not-run');
assert.equal(taskOutcome(dispatched).incomplete, true);
cursor = 0;
replies = [testCall, typeCall, '父项目两项检查通过。'];
const rechecked = await runAgent('继续检查项目成果', { ...continuationOptions, continuationState: JSON.parse(JSON.stringify(dispatched.continuationState)) });
assert.equal(rechecked.verification?.status, 'not-run', '旧输入不能抹掉该任务之后保存的自修改检查债务');
assert(rechecked.verification?.checks?.some(check => check.cmd === 'node' && check.args?.[0] === 'fix-check.mjs' && check.status === 'not-run'));
assert.equal(taskOutcome(rechecked).incomplete, true);
cursor = 0; commandEdits = false;
replies = [scriptCall('fix-check.mjs', true), testCall, typeCall, '原任务三项父检查均已复验。'];
const fullyRechecked = await runAgent('继续完成全部原验证', { ...continuationOptions, continuationState: JSON.parse(JSON.stringify(rechecked.continuationState)) });
assert.equal(fullyRechecked.verification?.status, 'passed', JSON.stringify(fullyRechecked.verification));
assert.equal(taskOutcome(fullyRechecked).incomplete, false);

const { availableFactChecks, indexProjectFacts } = await import('../api/projectFactChecks');
const { verificationDigest } = await import('../api/verificationIdentity');
const binding = availableFactChecks(fullyRechecked.verification, options.workspacePath).find(item => item.label === 'npm test');
assert.ok(binding);
const previous = JSON.parse(JSON.stringify(fullyRechecked.continuationState));
previous.sessionId = 'selective-facts-test';
previous.projectFactDigest = verificationDigest('withdrawn');
previous.projectFactIndex = { ...indexProjectFacts([]), checks: { [binding.identity]: verificationDigest('withdrawn') } };
cursor = 0; replies = ['已准备好复验。', '检查结束。']; invocations.length = 0;
const resumed = await runAgent('继续检查项目成果', { ...options, sessionId:previous.sessionId,
  autoVerifyAfterEdits:true, continuationState:previous, projectFactIndex:indexProjectFacts([]) });
assert.deepEqual(invocations.map(call => call.args), [['test']], '停用单条约定只重新执行对应的平台检查');
assert.equal(resumed.verification?.status,'passed', JSON.stringify(resumed.verification));
assert.equal(resumed.verification?.checks?.length, previous.verification.checks.length);
const handoffModels: string[] = [];
const { restartCheckpoint } = await import('./checkpoint-restart-fixture');
const restoredHandoff = await restartCheckpoint({ ...structuredClone(previous), sessionId: 'cross-provider-facts' });
const fixtureFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  handoffModels.push(JSON.parse(String(init?.body)).model);
  return fixtureFetch(input, init);
};
try {
  cursor = 0;
  invocations.length = 0;
  replies = ['继续复验。', '检查结束。'];
  const handoff = await runAgent('继续检查项目成果', {
    ...options, providerId: 'qwen', model: 'qwen-flagship', useSelectedModel: true, apiKey: 'fixture',
    sessionId: 'cross-provider-facts', autoVerifyAfterEdits: true,
    continuationState: restoredHandoff, projectFactIndex: indexProjectFacts([]),
  });
  assert.ok(handoffModels.length > 0 && handoffModels.every(model => model === 'qwen-flagship'), JSON.stringify(handoffModels));
  assert.deepEqual(invocations.map(call => call.args), [['test']], JSON.stringify([handoff.text,handoff.verification?.status]));
  assert.equal(handoff.verification?.status, 'passed');
  assert.equal(handoff.verification?.checks?.length, previous.verification.checks.length);
  assert.equal(handoff.continuationState?.verification?.status, 'passed');
} finally {
  globalThis.fetch = fixtureFetch;
}
cursor = 0; replies = [testCall, typeCall, '已通过。'];
const changedDuringRun = await runAgent('继续检查项目成果', { ...options, sessionId:'changed-while-checking',
  autoVerifyAfterEdits:true, projectFactDigest:verificationDigest('removed-before-finish'), projectFactIndex:indexProjectFacts([]) });
assert.equal(changedDuringRun.verification?.status,'not-run');
assert.match(changedDuringRun.text,/执行期间项目约定已变化/);
assert.equal(changedDuringRun.continuationState?.verification?.status,'not-run');
assert.ok(changedDuringRun.verification?.checks?.every(item => item.status !== 'passed'));
console.log('PASS 项目约定停用后，真实主循环只安排受影响的检查，收尾核对所有检查');
console.log('PASS 生产写子任务候选审查/回带/双次复验→父检查失效→保留历史自修改检查→完整父合同恢复（合成Provider/IPC）');
