import test from 'node:test';
import assert from 'node:assert/strict';
import { createContinuationTracker } from '../src/api/continuationState.ts';
import { taskOutcome, projectTaskCompletion } from '../src/api/taskOutcome.ts';
import { inspectVerificationResult } from '../src/api/commandVerificationEvidence.ts';

const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: true } };
const zero = { paths: [], total: 0, complete: true };
const base = { text: 'fixture completed', thinking: '', providerId: 'qwen', model: 'fixture',
  usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
  switched: false, toolCalls: 1, rejectedCalls: 0, mutated: false };
const success = observation => ({ success: true, result: { success: true, exit_code: 0,
  stdout: 'fixture tests passed', stderr: '', workspace_changes: observation } });
const create = seed => createContinuationTracker('fixture-session', 'D:/fixture', seed);
const restore = tracker => create(JSON.parse(JSON.stringify(tracker.snapshot())));
const observations = [
  ['missing', undefined], ['null', null], ['invalid', {}],
  ['contradictory paths', { paths: ['ghost.mjs'], total: 0, complete: true }],
  ['contradictory reason', { ...zero, reason: 'fixture incomplete' }],
  ['incomplete', { ...zero, complete: false }],
  ['changed', { paths: ['src.mjs'], total: 1, complete: true }],
];

for (const [label, wrapperSuccess, commandSuccess, exitCode, observation, status] of [
  ['计划仅因观察缺失未获验收', false, true, 0, undefined, 'not-run'],
  ['真实非零退出', false, false, 1, undefined, 'failed'],
  ['输出收集失败', false, false, 0, undefined, 'failed'],
  ['完整观察后Hook阻断', false, true, 0, zero, 'failed'],
  ['伪造passed不替代原始观察', true, true, 0, undefined, 'not-run'],
]) {
  test('共享判定保留' + label + '而不补造通过', () => {
    const result = { success: wrapperSuccess, result: { success: commandSuccess, exit_code: exitCode,
      workspace_changes: observation } };
    const recorded = { status: label === '伪造passed不替代原始观察' ? 'passed' : 'not-run' };
    const evidence = inspectVerificationResult(result, recorded);
    assert.equal(evidence.check.status, status);
    if (status === 'not-run') assert.match(evidence.check.diagnosticPreview.join('\n'), /工作区变化观察/);
  });
}

for (const [label, observation] of observations) {
  test('续做实时快照、重载和最终结果拒绝' + label + '观察的零退出', () => {
    const tracker = create();
    const outcome = success(observation);
    outcome.verification = { status: 'passed' };
    tracker.observe(command, outcome, true);
    assert.equal(tracker.snapshot().verification.status, 'not-run');
    assert.match(tracker.snapshot().verification.diagnosticPreview.join('\n'), /工作区变化观察/);
    const resumed = restore(tracker);
    const result = resumed.finish({ ...base, verification: { status: 'passed' } });
    assert.equal(result.verification.status, 'not-run');
    assert.equal(result.continuationState.verification.status, 'not-run');
    assert.equal(taskOutcome(result).incomplete, true);
    assert.equal(projectTaskCompletion(result, 1, result.verification).status, 'pending');
    resumed.observe(command, success(zero), true);
    assert.equal(taskOutcome(resumed.finish(base)).incomplete, false);
  });

  test('普通命令的' + label + '观察撤销历史通过且保留原因', () => {
    const tracker = create();
    tracker.observe(command, success(zero), true);
    assert.equal(tracker.snapshot().verification.status, 'passed');
    tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['inspect.mjs'] } }, success(observation), false);
    const result = restore(tracker).finish(base);
    assert.equal(result.verification.status, 'not-run');
    assert.match(result.verification.diagnosticPreview.join('\n'), /工作区变化观察/);
    assert.equal(taskOutcome(result).incomplete, true);
  });
}

test('没有既有检查的普通命令缺观察也必须保存待验证原因', () => {
  const tracker = create();
  tracker.observe(command, success(undefined), false);
  const state = restore(tracker).snapshot();
  assert.equal(state.verification.status, 'not-run');
  assert.match(state.verification.diagnosticPreview.join('\n'), /工作区变化观察/);
  const finished = tracker.finish({ ...base, verification: { status: 'passed' } });
  assert.equal(finished.verification.status, 'not-run', '最终概括不能覆盖本轮观察债务');
});

test('普通命令的完整零变化观察不无故撤销旧通过', () => {
  const tracker = create();
  tracker.observe(command, success(zero), true);
  tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['inspect.mjs'] } }, success(zero), false);
  assert.equal(taskOutcome(restore(tracker).finish(base)).incomplete, false);
});

for (const observation of [undefined, zero]) {
  test('真实非零失败与诊断不被观察能力覆盖：' + Boolean(observation), () => {
    const tracker = create();
    tracker.observe(command, { success: false, error: 'fixture assertion failed', result: {
      success: false, exit_code: 1, workspace_changes: observation,
      diagnostics: [{ file: 'sum.mjs', line: 7, message: 'fixture assertion' }],
      test_failures: [{ testName: 'sum test' }],
    } }, true);
    const result = restore(tracker).finish({ ...base, verification: { status: 'passed' } });
    assert.equal(result.verification.status, 'failed');
    assert.equal(result.verification.testFailureCount, 1);
    assert.deepEqual(result.verification.failedTests, ['sum test']);
    assert.match(result.verification.diagnosticPreview.join('\n'), /sum.mjs:7 fixture assertion/);
  });
}

test('取消或无退出码不能借用旧通过；重验通过不能抹掉取消操作的未知副作用', () => {
  for (const payload of [undefined, { success: false, exit_code: null, cancelled: true }, { success: true }]) {
    const tracker = create();
    tracker.observe(command, success(zero), true);
    tracker.observe(command, { success: false, result: payload }, true);
    assert.equal(taskOutcome(restore(tracker).finish(base)).incomplete, true);
    tracker.observe(command, success(zero), true);
    const completed = tracker.finish(base);
    assert.equal(completed.verification.status, 'passed');
    assert.equal(taskOutcome(completed).incomplete, payload?.cancelled === true);
    if (payload?.cancelled) assert.equal(completed.operationOutcomeUnknown, true, '重新验证不证明上一次取消操作没有外部副作用');
  }
});

test('完整零变化观察不会替输出收集失败开绿灯', () => {
  const tracker = create();
  tracker.observe(command, { ...success(zero), success: false, error: 'fixture incomplete pipe' }, true);
  const result = restore(tracker).finish(base);
  assert.equal(result.verification.status, 'failed');
  assert.match(result.verification.diagnosticPreview.join('\n'), /incomplete pipe/);
});

test('不同身份检查成功不能清除待验证或真实失败', () => {
  const tracker = create();
  tracker.observe(command, success(undefined), true);
  const other = { name: 'exec_command', arguments: { cmd: 'node', args: ['types.mjs'] } };
  tracker.observe(other, success(zero), true);
  assert.equal(taskOutcome(restore(tracker).finish(base)).incomplete, true);
  tracker.observe(command, success(zero), true);
  assert.equal(taskOutcome(tracker.finish(base)).incomplete, false);
});
