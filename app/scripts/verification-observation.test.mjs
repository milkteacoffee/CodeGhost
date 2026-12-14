import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCommandObservation } from '../src/api/commandVerificationEvidence.ts';
import { createVerificationState, pendingVerificationCommands } from '../src/api/verificationState.ts';
import { formatToolResults } from '../src/api/toolOutput.ts';
import { createDeliveryTracker } from '../src/api/taskDelivery.ts';


const zero = { paths: [], total: 0, complete: true };
const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'] } };

test('不可信命令变化不得伪造交付路径', () => {
  for (const changes of [undefined,
    { paths: ['ghost.mjs'], total: 1, complete: true, reason: 'scan failed' },
    { paths: ['ghost.mjs'], total: 1, complete: true, entries: [{ path: 'wrong.mjs', kind: 'file' }] },
    { paths: ['ghost.mjs'], total: 1.5, complete: true },
    { paths: ['ghost.mjs'], total: 1, complete: false },
  ]) {
    const tracker = createDeliveryTracker();
    tracker.observe(command, { success: true, result: { success: true, exit_code: 0, workspace_changes: changes } });
    assert.deepEqual(tracker.snapshot(true).changedPaths, [], JSON.stringify(changes));
  }
});
test('严格有效的命令变化仍记录交付，零变化不捏造新文件', () => {
  const tracker = createDeliveryTracker();
  tracker.observe(command, { success: true, result: { success: true, exit_code: 0,
    workspace_changes: { paths: ['sum.mjs'], total: 1, complete: true } } });
  tracker.observe(command, { success: true, result: { success: true, exit_code: 0, workspace_changes: zero } });
  assert.deepEqual(tracker.snapshot(true).changedPaths, ['sum.mjs']);
});
for (const value of [zero, { ...zero, entries: [] }, { ...zero, reason: '' }]) {
  test('严格完整零变化可用：' + JSON.stringify(value), () => {
    assert.equal(inspectCommandObservation(value).status, 'unchanged');
  });
}
for (const value of [undefined, null, false, 0, 'complete', [], {},
  { ...zero, paths: ['sum.mjs'] }, { ...zero, paths: ['../escape'] },
  { ...zero, paths: ['sum.mjs', 'sum.mjs'], total: 2 },
  { ...zero, paths: Array.from({ length: 65 }, (_, index) => 'file-' + index), total: 65 },
  { ...zero, paths: [123], total: 1 }, { ...zero, total: -1 }, { ...zero, total: 0.5 },
  { ...zero, total: NaN }, { ...zero, total: Infinity }, { ...zero, total: 40001 },
  { ...zero, complete: 'true' }, { ...zero, reason: 1 }, { ...zero, reason: null },
  { ...zero, reason: 'scan failed' }, { ...zero, entries: [{}] },
  { paths: ['sum.mjs'], total: 1, complete: true, entries: [{ path: 'wrong.mjs', kind: 'file' }] },
]) {
  test('缺失或畸形观察不能通过：' + JSON.stringify(value), () => {
    const observation = inspectCommandObservation(value);
    assert.equal(observation.status, 'unavailable');
    assert.match(observation.diagnostic, /工作区变化观察/);
    assert.equal(observation.changes, undefined);
  });
}
for (const value of [
  { paths: ['sum.mjs'], total: 1, complete: true },
  { paths: [], total: 1, complete: true },
  { paths: ['sum.mjs'], total: 40000, complete: true },
  { paths: ['sum.mjs'], total: 1, complete: true, entries: [{ path: 'sum.mjs', kind: 'file' }] },
]) {
  test('有效变化必须重新验证：' + JSON.stringify(value), () => {
    const observation = inspectCommandObservation(value);
    assert.equal(observation.status, 'changed');
    assert.deepEqual(observation.changes.paths, value.paths);
    assert.match(observation.diagnostic, /重新执行检查/);
  });
}
test('不完整观察保留可信路径，但不采用任意原始原因当模型指令', () => {
  const raw = { paths: ['sum.mjs'], total: 1, complete: false, reason: 'secret untrusted text' };
  const observation = inspectCommandObservation(raw);
  assert.equal(observation.status, 'unavailable');
  assert.deepEqual(observation.changes.paths, ['sum.mjs']);
  assert.match(observation.diagnostic, /不完整/);
  assert.ok(!observation.diagnostic.includes(raw.reason));
  observation.changes.paths.push('other.mjs');
  assert.deepEqual(raw.paths, ['sum.mjs']);
});
test('待验证原因可用于快照、续做和重新执行，且不会混入失败计数', () => {
  const diagnostic = inspectCommandObservation(undefined).diagnostic;
  const ledger = createVerificationState('D:/fixture');
  let result = ledger.observe(command, { status: 'not-run', exitCode: 0, diagnosticPreview: [diagnostic] }, 0).verification;
  assert.deepEqual(result.diagnosticPreview, [diagnostic]);
  assert.equal(result.testFailureCount, 0);
  assert.match(pendingVerificationCommands(result), /工作区变化观察/);
  const restored = createVerificationState('D:/fixture', JSON.parse(JSON.stringify(result)));
  assert.deepEqual(restored.snapshot(0).diagnosticPreview, [diagnostic]);
  result = restored.observe(command, { status: 'passed', exitCode: 0 }, 0).verification;
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.diagnosticPreview, []);
  assert.equal(pendingVerificationCommands(result), '');
});
test('普通命令未知变化撤销旧通过，没有已知文件时也保存原因', () => {
  const diagnostic = inspectCommandObservation(undefined).diagnostic;
  const ledger = createVerificationState('D:/fixture');
  let result = ledger.invalidate(0, diagnostic);
  assert.equal(result.status, 'not-run');
  assert.deepEqual(result.diagnosticPreview, [diagnostic]);
  assert.equal(createVerificationState('D:/fixture', JSON.parse(JSON.stringify(result))).snapshot(0).status, 'not-run');
  ledger.observe(command, { status: 'passed', exitCode: 0 }, 0);
  result = ledger.invalidate(0, diagnostic);
  assert.equal(result.status, 'not-run');
  assert.deepEqual(result.checks[0].diagnosticPreview, [diagnostic]);
  assert.deepEqual(result.diagnosticPreview, [diagnostic]);
});
test('真实失败优先于未知观察，原失败和诊断仍可恢复', () => {
  const ledger = createVerificationState('D:/fixture');
  ledger.observe(command, { status: 'failed', exitCode: 1, diagnosticCount: 1,
    diagnosticPreview: ['actual assertion failed'], testFailureCount: 1, failedTests: ['sum test'] }, 0);
  const other = { name: 'exec_command', arguments: { cmd: 'node', args: ['other.mjs'] } };
  const result = ledger.observe(other, { status: 'not-run', exitCode: 0,
    diagnosticPreview: [inspectCommandObservation(undefined).diagnostic] }, 0).verification;
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.diagnosticPreview, ['actual assertion failed']);
  assert.equal(result.diagnosticCount, 1);
  assert.equal(result.testFailureCount, 1);
  assert.deepEqual(result.failedTests, ['sum test']);
  assert.match(pendingVerificationCommands(result), /工作区变化观察/);
});
test('大输出仍先给模型未验证状态，不能把命令成功误当验证通过', () => {
  const diagnostic = inspectCommandObservation(undefined).diagnostic;
  const output = formatToolResults([{ success: true, verification: { status: 'not-run', diagnosticPreview: [diagnostic] },
    result: { success: true, exit_code: 0, stdout: 'x'.repeat(100000) } }], [command], 2000);
  assert.ok(output.length <= 2000);
  assert.match(output, /"status":"not-run"/);
  assert.match(output, /工作区变化观察/);
  assert.match(output, /截断/);
});
