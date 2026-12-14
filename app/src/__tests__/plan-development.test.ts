import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { fixtureVersion } from './workspace-version-fixture';
import { createHash } from 'node:crypto';
import { batchPlanChecks, verifyFileBatch, changedPlanPaths } from '../api/planAcceptance';
import type { PlanBlock } from '../data/types';

const batch = batchPlanChecks([
  { kind: 'file_exists', path: 'a.ts' },
  { kind: 'file_contains', path: 'a.ts', text: 'hello' },
  { kind: 'file_contains', path: 'a.ts', text: 'world' },
  { kind: 'command', cmd: 'node', args: ['--test'] },
  { kind: 'file_contains', path: 'a.ts', text: 'updated' },
]);
assert.equal(batch.length, 3);
let reads = 0;
assert.equal(batch[0].kind, 'file');
if (batch[0].kind !== 'file') throw Error('fixture');
const checked = await verifyFileBatch(batch[0], { read: async () => { reads++; return 'hello world'; }, exists: async () => true });
assert.equal(checked.success, true); assert.equal(reads, 1);
const missing = await verifyFileBatch(batch[0], { read: async () => { throw Error('Must not read absent file'); }, exists: async () => false });
assert.equal(missing.success, false);
assert.deepEqual(changedPlanPaths({ workspaceIdentity: 'w', files: [{ path: 'a', fingerprint: '1' }] }, { workspaceIdentity: 'w', files: [{ path: 'a', fingerprint: '2' }] }), ['a']);
assert.equal(changedPlanPaths(undefined, { workspaceIdentity: 'w', files: [] }), undefined);

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
const files = new Map([['a.ts', 'old'], ['a.test.ts', 'real tests']]);
let nativeReads = 0;
let commands = 0;
let discoveries = 0;
let changeDuringCommand = false;
let failCommand = false;
let stopController: AbortController | undefined;
let stoppedEvidence = 0;
let rejection: 'reject' | 'timeout' | undefined;
let requestedRounds = 0;
let commandApprovals = 0;
const snapshot = (paths: string[]) => ({ workspaceIdentity: 'w', files: paths.map(path => ({ path,
  fingerprint: files.has(path) ? `sha256:${createHash('sha256').update(files.get(path)!).digest('hex')}` : 'missing' })) });
const invoke = async (command: string, args: any = {}) => {
  if (command === 'get_api_key') return 'fixture';
  if (command === 'workspace_code_version') return fixtureVersion(files);
  if (command === 'capture_task_snapshot') return snapshot(args.paths);
  if (command === 'verify_task_snapshot') { assert.deepEqual(args.snapshot, snapshot(args.snapshot.files.map((file: any) => file.path))); return; }
  if (command === 'guarded_task_edit') { files.set(args.arguments.path, args.arguments.content); return snapshot(args.snapshot.files.map((file: any) => file.path)); }
  if (command === 'checkpoint_capture') return null;
  if (command === 'create_checkpoint') return { runId: args.runId, createdAt: new Date().toISOString(), label: args.label, fileCount: args.paths.length, paths: args.paths, totalBytes: 3 };
  if (command === 'read_file') { nativeReads++; return { success: true, data: files.get(args.path) }; }
  if (command === 'path_exists') return { success: true, data: files.has(args.path) };
  if (command === 'discover_project_checks') { discoveries++; return [{ label: '相关测试', cmd: 'node', args: ['--test'] }]; }
  if (command === 'discover_project_check_report') { discoveries++; return { checks: [{ label: '相关测试', cmd: 'node', args: ['--test'] }], unavailable: [] }; }
  if (command === 'exec_command') {
    commands++;
    if (stopController) {
      stopController.abort();
      return { success: false, cancelled: true, exit_code: 1, stdout: 'partial plan check', stderr: 'stopped',
        workspace_changes: { paths: [], total: 0, complete: true } };
    }
    const before = files.get('a.ts');
    if (changeDuringCommand) files.set('a.ts', 'changed by command ' + commands);
    const changed = before !== files.get('a.ts');
    return { success: !failCommand, exit_code: failCommand ? 1 : 0, stdout: failCommand ? 'test failed' : 'tests passed', stderr: '',
      workspace_changes: { paths: changed ? ['a.ts'] : [], total: changed ? 1 : 0, complete: true,
        ...(!changed ? { code_version: fixtureVersion(files) } : {}) } };
  }
  if (command === 'cancel_command') return;
  throw Error(`Unexpected ${command}`);
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { runAgent } = await import('../api/agent');
let plan: PlanBlock;
const call = (name: string, args: object) => '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';
const progress = (index: number, status: string) => call('update_plan_step', { runId: plan.runId, planId: plan.planId, attemptId: plan.attemptId, stepId: plan.steps[index].id, status, evidence: '实际文件已修改' });
async function run(commandContract: boolean, repeatUnchanged = false) {
  files.set('a.ts', 'old'); commands = discoveries = nativeReads = 0;
  let round = 0;
  requestedRounds = 0;
  globalThis.fetch = async () => {
    requestedRounds++;
    const replies = [
      () => '```plan\n' + JSON.stringify({ summary: '修复已有项目', steps: [
        { text: '修复实现', acceptance: '包含修复', paths: ['a.ts'], checks: [{ kind: 'file_exists', path: 'a.ts' }, { kind: 'file_contains', path: 'a.ts', text: 'hello' }, { kind: 'file_contains', path: 'a.ts', text: 'world' }], dependsOn: [] },
        ...(commandContract ? [{ text: '运行已有测试', acceptance: '测试成功', paths: ['a.ts', 'a.test.ts'], checks: [{ kind: 'command', cmd: 'node', args: ['--test'] }], dependsOn: ['0'] }] : []),
      ] }) + '\n```',
      () => progress(0, 'doing') + '\n' + call('write_file', { path: 'a.ts', content: 'hello world' }),
      () => progress(0, 'done'),
      () => commandContract ? progress(1, 'doing') + '\n' + (repeatUnchanged ? call('write_file', { path: 'a.ts', content: 'hello world' }) + '\n' : '') + progress(1, 'done')
        + (rejection ? '\n' + call('write_file', { path: 'a.ts', content: 'must not execute' }) : '') : '文件检查已完成。',
      () => '实际测试已执行。',
      () => '任务结果。',
    ];
    const text = replies[Math.min(round++, replies.length - 1)]();
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\ndata: [DONE]\n\n`);
  };
  return runAgent('修复已有项目并运行测试', { providerId: 'deepseek', model: 'fixture', mode: 'plan', workspacePath: 'D:/fixture', maxIterations: 7, autoVerifyAfterEdits: true,
    signal: stopController?.signal,
    onToolCall: (call, result) => {
      if (repeatUnchanged && call.name === 'write_file' && plan.steps[0].s === 'done') {
        assert.equal(result.changed, false);
        assert.equal(plan.steps[0].s, 'done', '原样写回不使已验收依赖失效');
      }
      if (call.name === 'exec_command' && result.result?.cancelled) { stoppedEvidence++; assert.equal(result.result.stdout, 'partial plan check'); }
    },
    onPlanReady: async draft => { plan = draft.record!; return { kind: 'approve' }; }, onPlanUpdate: current => { plan = current; }, onApprovalRequest: async request => {
      if (request.tool.name === 'exec_command') { commandApprovals++; if (rejection) return rejection; }
      return 'approve-all';
    } });
}
const fileOnly = await run(false);
assert.equal(discoveries, 2, '文件验收仍需发现项目检查，并在交付前复核合同');
assert.equal(commands, 1); assert.equal(nativeReads, 1, 'Adjacent checks use one content read');
assert.equal(fileOnly.verification?.status, 'passed'); assert.equal(fileOnly.planIncomplete, false);
const commandPlan = await run(true);
assert.equal(discoveries, 2, '计划命令通过后仍需核对项目合同，不能重复运行命令');
assert.equal(commands, 1); assert.equal(commandPlan.verification?.exitCode, 0);
assert.equal(commandPlan.planIncomplete, false, 'Unchanged files keep accepted dependencies');
const unchangedPlan = await run(true, true);
assert.equal(unchangedPlan.planIncomplete, false, '原样写回已验收文件后依赖步骤仍可正常执行');
assert.equal(unchangedPlan.verification?.status, 'passed');
assert.equal(commands, 1, '原样写回不导致重复运行项目检查');
changeDuringCommand = true;
const changed = await run(true);
assert.equal(changed.planIncomplete, true, 'Command edits invalidate previously accepted files and dependent steps');
assert.equal(changed.verification?.status, 'not-run', 'A plan command that changes code must also be reverified');
changeDuringCommand = false; failCommand = true;
const failed = await run(true);
assert.equal(failed.verification?.status, 'failed'); assert.equal(failed.planIncomplete, true);
assert.equal(plan!.steps[0].s, 'done', 'A failed check without file changes preserves previously accepted implementation');
failCommand = false; stopController = new AbortController();
await assert.rejects(run(true), { name: 'AbortError' });
assert.equal(stoppedEvidence, 1, 'Independent plan checks publish cancellation output before stopping');
assert.equal(plan!.status, 'interrupted');
assert.equal(plan!.steps[0].s, 'done');
assert.notEqual(plan!.steps[1].s, 'done', 'A cancelled acceptance command cannot complete the plan');
stopController = undefined;
for (const decision of ['reject', 'timeout'] as const) {
  rejection = decision;
  commandApprovals = 0;
  const rejectedAcceptance = await run(true);
  assert.equal(commandApprovals, 1, '独立验收不能沿用approve-all绕过命令确认');
  assert.equal(commands, 0, '拒绝验收后不能执行底层命令');
  assert.equal(files.get('a.ts'), 'hello world', '同批后续写入必须停止');
  assert.match(rejectedAcceptance.text, decision === 'timeout' ? /超时/ : /拒绝/);
  assert.equal(requestedRounds, 4, '拒绝后不再请求模型');
  assert.equal(rejectedAcceptance.rejectedCalls, 1);
  assert.equal(rejectedAcceptance.planIncomplete, true);
  assert.notEqual(rejectedAcceptance.verification?.status, 'passed');
}
console.log('项目开发计划回归通过：批量文件验收、真实测试门、命令依赖保留、变更失效与失败阻断');
