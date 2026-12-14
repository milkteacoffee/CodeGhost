import test from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../data/types';
import { projectContains, selectSessionDirectory, sessionProjectRoot } from '../api/sessionProjectBinding';
import { createContinuationTracker, selectContinuation } from '../api/continuationState';
import { createHeadlessSession } from '../api/headlessSession';

const root = 'D:/fixture/project';
const session = { id: 'project-session', workspacePath: root, messages: [], status: 'done' } as unknown as Session;
const seed = createContinuationTracker(session.id, root).snapshot();

test('PC同项目根→子目录→根保留原任务身份和原始失败证据', () => {
  const original = { ...session, continuationState: seed };
  const selected = selectSessionDirectory(original, root + '/src');
  assert.equal(selected.sameProject, true);
  const child = { ...original, ...selected.patch };
  assert.equal(sessionProjectRoot(child), root); assert.equal(child.workspacePath, root + '/src');
  assert.deepEqual(selectContinuation(child, '继续修复'), seed);
  assert.doesNotThrow(() => createContinuationTracker(child.id, sessionProjectRoot(child), selectContinuation(child, '继续')));
  assert.equal(selectSessionDirectory(child, root).sameProject, true);
  assert.equal(selectSessionDirectory(child, 'D:/fixture/other').sameProject, false);
  assert.deepEqual(original.continuationState, seed);
});

test('IDE共享会话恢复允许同一稳定项目工作目录，拒绝跨项目和路径别名', () => {
  const previous = { ...session, continuationState: seed };
  const request = { prompt: '继续', workspace: root + '/src', allowWrite: true, outputFormat: 'json' as const };
  const child = createHeadlessSession(request, previous);
  assert.equal(child.projectRootPath, root); assert.equal(child.workspacePath, root + '/src');
  assert.deepEqual(child.continuationState, seed);
  assert.equal(createHeadlessSession({ ...request, workspace: root }, child).projectRootPath, root);
  for (const workspace of ['D:/fixture/project-2', root + '/../other', 'D:/fixture/other']) {
    assert.throws(() => createHeadlessSession({ ...request, workspace }, previous));
  }
  assert.throws(() => createContinuationTracker('foreign', root, seed));
});

test('旧错误改绑可从原始续做根恢复，不把其他项目证据重新盖章', () => {
  assert.equal(sessionProjectRoot({ ...session, workspacePath: root + '/src', continuationState: seed }), root);
  assert.equal(sessionProjectRoot({ ...session, workspacePath: 'D:/other', continuationState: seed }), 'D:/other');
  assert.equal(projectContains('D:/Project', 'd:\\project\\src'), true);
  assert.equal(projectContains(root, root + '/src/..'), false);
  assert.equal(sessionProjectRoot({}), '');
  assert.equal(sessionProjectRoot({ workspacePath: root, projectRootPath: 'D:/other' }), root);
  assert.throws(() => selectSessionDirectory(session, ''));
  assert.equal(projectContains('', root), false); assert.equal(projectContains(root, ''), false);
});
