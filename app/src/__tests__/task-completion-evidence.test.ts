import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTaskCompletion } from '../api/taskOutcome';

const base = { rejectedCalls: 0 };
test('模型回复或普通工具结束不等于独立验证通过', () => {
  assert.equal(projectTaskCompletion(base, 0).badge[1], '已回复');
  assert.equal(projectTaskCompletion(base, 3).badge[1], '执行结束');
  assert.equal(projectTaskCompletion(base, 3).lastVerification, undefined);
  assert.equal(projectTaskCompletion(base, 3, { status: 'passed' }).badge[1], '已完成');
});
test('独立验证失败不能被模型结束文本或缺失的运行字段覆盖', () => {
  const completion = projectTaskCompletion(base, 3, { status: 'failed', attempts: 1 });
  assert.equal(completion.status, 'pending');
  assert.equal(completion.badge[0], 'warning');
  assert.match(completion.meta, /验证失败/);
  assert.equal(completion.lastVerification?.status, 'failed');
});
test('独立未验证证据不标记完成', () => {
  const completion = projectTaskCompletion(base, 1, { status: 'not-run' });
  assert.equal(completion.status, 'pending');
  assert.equal(completion.badge[1], '待验证');
});
test('传入工具验证证据作为明确来源，不混用旧状态', () => {
  const completion = projectTaskCompletion({ ...base, verification: { status: 'passed' } }, 2, { status: 'failed' });
  assert.equal(completion.status, 'pending');
  assert.equal(completion.lastVerification?.status, 'failed');
  assert.doesNotMatch(completion.meta, /验证通过/);
});
test('独立通过与指令警告可以共存，拒绝和未交付仍阻止完成', () => {
  const passed = { status: 'passed' as const };
  assert.equal(projectTaskCompletion({ ...base, commandWarnings: 1 }, 2, passed).status, 'done');
  assert.deepEqual(projectTaskCompletion({ ...base, commandWarnings: 1 }, 2, passed).badge, ['warning', '已完成 · 指令警告']);
  assert.equal(projectTaskCompletion({ ...base, rejectedCalls: 1 }, 2, passed).status, 'pending');
  assert.equal(projectTaskCompletion({ ...base, commandExecutionPending: true }, 2, passed).status, 'pending');
});

test('运行结果中的验证证据也会展示与独立持久化，数组不共享引用', () => {
  const evidence = { status: 'passed' as const, args: ['test'], failedTests: ['sample'], checks: [{ status: 'passed' as const }] };
  const completion = projectTaskCompletion({ ...base, verification: evidence }, 1);
  assert.equal(completion.status, 'done');
  assert.match(completion.meta, /验证通过/);
  assert.deepEqual(JSON.parse(JSON.stringify(completion.lastVerification)), evidence);
  evidence.args.push('changed');
  evidence.checks[0].status = 'passed';
  assert.deepEqual(completion.lastVerification?.args, ['test']);
  assert.notEqual(completion.lastVerification?.checks?.[0], evidence.checks[0]);
});
test('已验证原成果不能代替本次尚未交付的修改', () => {
  const completion = projectTaskCompletion({ ...base, delivery: { required: true, changedPaths: ['old.ts'], revision: { changedPaths: [] } } }, 2, { status: 'passed' });
  assert.equal(completion.status, 'pending');
  assert.match(completion.meta, /本次修改尚未交付/);
  const delivered = projectTaskCompletion({ ...base, delivery: { required: true, changedPaths: ['new.ts'], revision: { changedPaths: ['new.ts'] } } }, 3, { status: 'passed' });
  assert.equal(delivered.status, 'done');
});
