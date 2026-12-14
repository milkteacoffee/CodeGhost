import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import type { Session } from '../data/types';
import { projectTaskCompletion } from '../api/taskOutcome';
import { recoverInterruptedSession } from '../api/sessionRecovery';

for (const patch of [{ verification: { status: 'not-run' as const } }, { budgetExhausted: true }, { planIncomplete: true }, { planRejected: true }, { rejectedCalls: 1 }]) {
  const projected = projectTaskCompletion({ rejectedCalls: 0, ...patch }, 1);
  assert.equal(projected.status, 'pending');
  assert.equal(projected.badge[0], 'pending');
}
for (const patch of [{ editIncomplete: true }, { summaryFailure: 'synthetic failure' }, { planningFailed: true }]) {
  assert.equal(projectTaskCompletion({ rejectedCalls: 0, ...patch }, 1).status, 'err');
}
for (const patch of [{ stalled: true }]) {
  assert.equal(projectTaskCompletion({ rejectedCalls: 0, ...patch }, 1).status, 'pending');
}
assert.equal(projectTaskCompletion({ rejectedCalls: 0, verification: { status: 'passed' } }, 1).status, 'done');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, budgetExhausted: true, verification: { status: 'passed' } }, 1).status, 'pending');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, budgetExhausted: true, verification: { status: 'failed' } }, 1).status, 'pending');
const session: Session = { id: 'fixture', title: 'fixture', model: 'fixture', time: '', status: 'err', badge: ['err', '待验证'], meta: '', chips: [], messages: [], files: [] };
const migrated = recoverInterruptedSession(session);
assert.equal(migrated.status, 'pending');
assert.equal(session.status, 'err', '迁移不修改调用方记录');
assert.equal(recoverInterruptedSession({ ...session, lastVerification: { status: 'failed' } }).status, 'err');
assert.equal(recoverInterruptedSession({ ...session, messages: [{ t: 'error', text: '真实失败' }] }).status, 'err');
assert.equal(recoverInterruptedSession({ ...session, badge: ['err', '验证失败'] }).status, 'err');
assert.equal(recoverInterruptedSession({ ...session, status: 'run' }).status, 'err');
assert.equal(recoverInterruptedSession({ ...session, messages: [{ t: 'text', taskInterruption: 'command-failed' }] }).status, 'err');
for (const debt of [{ subAgents: ['failed-task'] }, { unresolved: ['unidentified-failure'] }, { dispatchFailures: [['task', 'failed']] }]) {
  assert.equal(recoverInterruptedSession({ ...session, continuationState: {
    version: 1, sessionId: session.id, taskId: 'task', workspace: '', commands: [], edits: [], ...debt,
  } as any }).status, 'err', '旧会话存在未恢复失败时不能只凭标签改为待继续');
}
assert.equal(recoverInterruptedSession({ ...session, status: 'done', badge: ['done', '已完成'] }).status, 'done');

const react = await import('react');
(globalThis as any).React = react;
(globalThis as any).document = { hidden: false };
const hook = registerHooks({ load(url, context, nextLoad) { return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context); } });
const { renderToStaticMarkup } = await import('react-dom/server');
const { TaskArtifacts } = await import('../components/TaskArtifacts');
const { VerificationEvidence } = await import('../components/VerificationEvidence');
const { DevelopmentActivity } = await import('../components/DevelopmentActivity');
hook.deregister();
const completion = { disabled: false, undoDisabled: true, undoReason: 'fixture', onUndo() {}, onContinue() {} };
const markup = renderToStaticMarkup(react.createElement(TaskArtifacts, { artifacts: [{ id: 'change', kind: 'change', path: 'Sort.java', title: 'Sort.java', status: 'ok' }], workspacePath: 'D:/fixture', hasVerificationEvidence: true, completion },
  react.createElement(VerificationEvidence, { verification: { status: 'passed', attempts: 2 }, onPrepare() {} })));
assert.match(markup, /交付与操作/);
assert.match(markup, /变更文件（1 项）/);
assert.doesNotMatch(markup, /task-artifacts-details[^>]*open=/, '文件列表默认折叠');
assert.equal((markup.match(/verification-evidence/g) || []).length, 1, '当前验证只显示一份');
assert.match(markup, /在文件夹中显示 Sort.java/);
assert.match(markup, /选择其他应用… Sort.java/);
const activity = { runId: 1, workspacePath: 'D:/fixture', phase: 'running' as const, detail: '合成操作记录', ended: false, startedAt: 1, updatedAt: 10, omittedEntries: 0, failedTools: 0, blockedTools: 0,
  entries: ['read_file', 'read_file', 'write_file', 'write_file', 'exec_command', 'exec_command'].map((tool, index) => ({ id: index + 1, kind: 'tool' as const, phase: 'running' as const, label: tool, tool, status: 'completed' as const, startedAt: 1, finishedAt: 2 })) };
const activityMarkup = renderToStaticMarkup(react.createElement(DevelopmentActivity, { activity, embedded: true }));
for (const [category, label] of [['read', '读取文件'], ['edit', '编辑文件'], ['run', '运行命令']]) {
  assert.ok(activityMarkup.includes(`data-category="${category}"`));
  assert.ok(activityMarkup.includes(`批量${label}`));
}
assert.match(activityMarkup, /2 已结束/);
const chat = readFileSync('src/components/Chat.tsx', 'utf8');
assert.match(chat, /task-result-heading/);
assert.match(chat, /<TaskResultDetails/);
console.log('PASS: honest session colors, saved-state migration and compact categorized results');
