import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message, Session } from '../data/types';
import { projectTaskCompletion, taskInterruption, taskInterruptionText, taskOutcome } from '../api/taskOutcome';
import { taskResultPresentation } from '../api/taskResultPresentation';
import { recoverInterruptedSession } from '../api/sessionRecovery';

function session(messages: Message[], extra: Partial<Session> = {}): Session {
  return { id: 'warning-fixture', title: '合成任务', model: 'fixture', time: '', status: 'err',
    badge: ['err', '命令失败'], meta: '', chips: [], files: [], messages, ...extra };
}

test('已完成任务带未恢复普通命令失败：整体done黄灯，不生成中断', () => {
  const result = { rejectedCalls: 0, commandIncomplete: true, commandWarnings: 4 };
  assert.equal(taskOutcome(result).incomplete, false);
  assert.equal(taskInterruption(result), undefined);
  assert.match(taskInterruptionText('command-failed')!, /不等同于整个任务失败/);
  const verification = { status: 'passed' as const, exitCode: 0 };
  const completion = projectTaskCompletion(result, 29, verification);
  assert.equal(completion.status, 'done');
  assert.deepEqual(completion.badge, ['warning', '已完成 · 指令警告']);
  const message: Message = { t: 'text', text: '成果已完成', commandWarnings: 4, verification,
    artifacts: [{ id: 'cmd', kind: 'command', title: '查询', status: 'failed' }] };
  const presentation = taskResultPresentation(message);
  assert.equal(presentation.severity, 'warning');
  assert.match(presentation.warning, /任务已完成.*存在指令执行失败（4 次）/);
  assert.doesNotMatch(presentation.warning, /任务未完成|1 项操作失败/);
  assert.equal(presentation.followup, undefined);
});

test('截图边界：预算耗尽、失败检查、四次指令异常整体黄灯但不伪造通过', () => {
  const verification = { status: 'failed' as const, command: 'node verify_report.mjs', exitCode: 1 };
  const completion = projectTaskCompletion({ rejectedCalls: 0, budgetExhausted: true, commandWarnings: 4, verification }, 29, verification);
  assert.equal(completion.status, 'pending');
  assert.deepEqual(completion.badge, ['warning', '执行结束 · 存在警告']);
  assert.deepEqual(JSON.parse(JSON.stringify(completion.lastVerification)), verification);
  const message: Message = { t: 'text', text: '已输出报告', commandWarnings: 4,
    taskInterruption: 'execution-limit', verification };
  const presentation = taskResultPresentation(message);
  assert.equal(presentation.severity, 'warning');
  assert.match(presentation.warning, /验证未通过/);
  assert.match(presentation.warning, /4 次命令执行失败/);
  assert.doesNotMatch(presentation.warning, /执行已结束/);
  assert.doesNotMatch(presentation.warning, /任务已完成/);
  assert.equal(presentation.followup, 'task-resume');
});

test('真正编辑、模型和计划失败不因普通命令警告而改成完成', () => {
  for (const patch of [{ editIncomplete: true }, { summaryFailure: 'fixture error' }, { planningFailed: true }]) {
    const completion = projectTaskCompletion({ rejectedCalls: 0, commandWarnings: 4, ...patch }, 3);
    assert.equal(completion.status, 'err');
    assert.equal(completion.badge[0], 'err');
  }
  for (const taskInterruption of ['edit-failed', 'summary-failed'] as const) {
    assert.equal(taskResultPresentation({ t: 'text', commandWarnings: 2, taskInterruption }).severity, 'error');
  }
  assert.equal(taskResultPresentation({ t: 'text', commandWarnings: 1, artifacts: [
    { id: 'edit', kind: 'change', title: 'file.ts', status: 'failed' },
  ] }).severity, 'error');
  for (const patch of [{ stalled: true }, { commandExecutionPending: true }, { planIncomplete: true }, { rejectedCalls: 1 }]) {
    assert.equal(projectTaskCompletion({ rejectedCalls: 0, commandWarnings: 1, ...patch }, 1).status, 'pending');
  }
});

test('旧会话完成伴普通命令失败迁移done黄灯，重开幂等且不改原始记录', () => {
  const original = session([{ t: 'user', text: '制作报告' }, { t: 'text', text: '报告已交付', taskInterruption: 'command-failed' }]);
  const migrated = recoverInterruptedSession(original);
  assert.equal(migrated.status, 'done');
  assert.deepEqual(migrated.badge, ['warning', '执行结束 · 指令警告']);
  assert.equal(original.status, 'err');
  assert.equal(migrated.messages, original.messages);
  assert.equal(recoverInterruptedSession(migrated), migrated);
  assert.equal(recoverInterruptedSession(JSON.parse(JSON.stringify(migrated))).status, 'done');
  assert.doesNotMatch(taskResultPresentation(original.messages[1]).warning, /任务已完成/);
  const stale = session(original.messages, { lastVerification: { status: 'passed' }, badge: ['warning', '已完成 · 指令警告'] });
  assert.equal(recoverInterruptedSession(stale).badge[1], '执行结束 · 指令警告');
  const verified = session([{ ...original.messages[1], verification: { status: 'passed' } }]);
  assert.equal(recoverInterruptedSession(verified).badge[1], '已完成 · 指令警告');
  const counted = recoverInterruptedSession(session([{ t: 'text', text: '成果', commandWarnings: 4 }]));
  assert.match(counted.meta, /4 次指令执行失败/);
  const artifact = recoverInterruptedSession(session([{ t: 'text', text: '成果', artifacts: [
    { id: 'cmd', kind: 'command', title: '查询', status: 'failed' },
  ] }]));
  assert.equal(artifact.status, 'done');
});

test('旧截图验证红灯迁移为黄灯，验证证据与中断原样保留', () => {
  const message: Message = { t: 'text', text: '报告已输出', commandWarnings: 4,
    taskInterruption: 'execution-limit', verification: { status: 'failed', exitCode: 1 } };
  const original = session([message], { badge: ['err', '验证失败'], lastVerification: message.verification });
  const migrated = recoverInterruptedSession(original);
  assert.equal(migrated.status, 'pending');
  assert.equal(migrated.badge[0], 'warning');
  assert.equal(migrated.messages, original.messages);
  assert.equal(migrated.lastVerification, message.verification);
  assert.match(migrated.meta, /验证未通过/);
  assert.equal(recoverInterruptedSession(migrated), migrated);
});

test('迁移不吞掉其他失败、不跨轮继承、不重放操作', () => {
  const final: Message = { t: 'text', text: '完成', commandWarnings: 1 };
  for (const message of [{ t: 'error', text: 'provider failure' }, { ...final, taskInterruption: 'edit-failed' },
    { ...final, taskInterruption: 'summary-failed' }, { ...final, artifacts: [{ id: 'edit', kind: 'change', title: 'file.ts', status: 'failed' }] }] as Message[]) {
    const original = session([final, message]); assert.equal(recoverInterruptedSession(original), original);
  }
  for (const messages of [[], [{ t: 'user', text: '下一轮' }], [{ t: 'text', text: '没有失败记录' }]] as Message[][]) {
    const original = session(messages); assert.equal(recoverInterruptedSession(original), original);
  }
  for (const patch of [{ edits: ['file.ts'] }, { subAgents: ['child'] }, { dispatchFailures: [['child', 'error']] }, { unresolved: ['unknown'] }]) {
    const original = session([final], { continuationState: { version: 1, sessionId: 'warning-fixture', taskId: 'task',
      workspace: '', commands: [], edits: [], ...patch } as Session['continuationState'] });
    assert.equal(recoverInterruptedSession(original).status, 'pending');
  }
  for (const patch of [{ verification: { status: 'not-run' } }, { delivery: { required: true, changedPaths: [] } }, { text: '' }]) {
    assert.equal(recoverInterruptedSession(session([{ ...final, ...patch } as Message])).status, 'pending');
  }
  const plain = session([final], { status: 'done', badge: ['done', '已完成'] });
  assert.equal(recoverInterruptedSession(plain), plain);
  assert.equal(taskResultPresentation({ t: 'text', text: '正常完成' }).warning, '');
});
