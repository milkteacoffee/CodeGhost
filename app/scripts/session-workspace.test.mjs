import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessSession } from '../src/api/headlessSession.ts';
import { createContinuationTracker } from '../src/api/continuationState.ts';
import { sessionWorkspaceKey } from '../src/api/sessionWorkspace.ts';

const windows = value => value.replaceAll('/', String.fromCharCode(92));
const request = workspace => ({ prompt: '继续', workspace, outputFormat: 'json', allowWrite: false });
const session = workspacePath => ({ id: 'shared-session', title: '隔离历史', model: 'fixture', workspacePath,
  time: '', status: 'done', badge: ['done', '待执行'], meta: '', chips: [], files: [], turnCount: 1,
  messages: [{ t: 'user', text: '保留原始历史' }] });
const seed = workspace => ({ version: 1, sessionId: 'shared-session', taskId: 'original-task', workspace,
  edits: [], commands: [], unresolved: ['原任务尚未验证'] });

test('新会话保留宿主授权路径和默认模型，不提前规范化真实路径', () => {
  const fresh = createHeadlessSession(request('D:/Projects/项目'));
  assert.match(fresh.id, /^headless-/);
  assert.equal(fresh.workspacePath, 'D:/Projects/项目');
  assert.equal(fresh.model, '');
  assert.deepEqual(fresh.messages, []);
  assert.equal(createHeadlessSession({ ...request('D:/'), model: 'selected' }).model, 'selected');
});

test('比较键拒绝无效扩展语法、保留POSIX空白和不确定别名', () => {
  for (const value of ['//?/D:/repo', windows('//?/D:/repo') + '/child', windows('//?/D:relative'),
    windows('//?/D:/NUL/file'), 'D:/repo/../other', '//server', 'D:/repo' + String.fromCharCode(0)]) {
    assert.equal(sessionWorkspaceKey(value), undefined, value);
  }
  assert.equal(sessionWorkspaceKey('  '), '');
  assert.notEqual(sessionWorkspaceKey('/workspace/Repo'), sessionWorkspaceKey('/workspace/repo'));
  assert.notEqual(sessionWorkspaceKey('/workspace/a/../b'), sessionWorkspaceKey('/workspace/b'));
});

const equivalent = [
  ['drive', 'D:/Projects/中文 项目', windows('//?/D:/Projects/中文 项目')],
  ['drive-reverse', windows('//?/d:/projects/Demo'), 'D:/Projects/Demo/'],
  ['drive-root', 'D:/', windows('//?/d:/')],
  ['unc', windows('//server/share/项目'), windows('//?/UNC/SERVER/SHARE/项目')],
  ['unc-root', '//Server/Share/', windows('//?/UNC/server/share/')],
  ['ordinary-windows', windows('d:/Workspace'), 'D:/Workspace/'],
  ['ordinary-unc', '//Server/Share', windows('//server/share/')],
  ['posix', '/workspace/项目/', '/workspace/项目'],
  ['posix-root', '/', '/'],
  ['relative-literal', '.', '.'],
];

for (const [name, savedPath, currentPath] of equivalent) {
  test('等价路径保留会话与续做证据：' + name, () => {
    const original = session(savedPath);
    const previous = structuredClone(original);
    const restored = createHeadlessSession(request(currentPath), original);
    assert.deepEqual(restored, previous);
    assert.notEqual(restored, original);
    restored.messages[0].text = '只能修改副本';
    assert.deepEqual(original, previous);
    const evidence = seed(savedPath);
    const tracker = createContinuationTracker(original.id, currentPath, evidence);
    const snapshot = tracker.snapshot();
    assert.equal(snapshot.workspace, savedPath);
    assert.equal(snapshot.taskId, 'original-task');
    assert.deepEqual(snapshot.unresolved, evidence.unresolved);
    assert.deepEqual(evidence, seed(savedPath));
  });
}

const different = [
  ['different-drive', 'C:/repo', windows('//?/D:/repo')],
  ['sibling', 'D:/repo', windows('//?/D:/repo-other')],
  ['unc-share', '//server/share', windows('//?/UNC/server/other')],
  ['unc-server', '//server/share', windows('//?/UNC/other/share')],
  ['posix-case', '/workspace/Repo', '/workspace/repo'],
  ['posix-backslash', '/workspace/a' + String.fromCharCode(92) + 'b', '/workspace/a/b'],
  ['drive-relative', 'D:', 'D:/'],
  ['dot-segment', 'D:/repo', windows('//?/D:/child/../repo')],
  ['dot-name', 'D:/repo', windows('//?/D:/repo.')],
  ['space-name', 'D:/repo', windows('//?/D:/repo ')],
  ['symbolic-alias', 'D:/alias', windows('//?/D:/target')],
];

test('同项目子目录只改变当前目录，旧证据仍绑定原项目根', () => {
  const original = { ...session('D:/repo'), continuationState: seed('D:/repo') };
  const restored = createHeadlessSession(request(windows('//?/D:/repo/child')), original);
  assert.equal(restored.projectRootPath, 'D:/repo');
  assert.equal(restored.workspacePath, windows('//?/D:/repo/child'));
  assert.deepEqual(restored.continuationState, original.continuationState);
  assert.throws(() => createContinuationTracker(original.id, restored.workspacePath, original.continuationState), /会话或工作区/);
  assert.doesNotThrow(() => createContinuationTracker(original.id, restored.projectRootPath, original.continuationState));
});

for (const [name, savedPath, currentPath] of different) {
  test('非等价路径拒绝恢复：' + name, () => {
    const original = session(savedPath);
    const before = structuredClone(original);
    assert.throws(() => createHeadlessSession(request(currentPath), original), /不匹配/);
    assert.throws(() => createContinuationTracker(original.id, currentPath, seed(savedPath)), /会话或工作区/);
    assert.deepEqual(original, before);
  });
}

for (const value of ['//?/GLOBALROOT/Device/HarddiskVolume1/repo', '//./C:/repo', '/??/D:/repo',
  '//?/Volume{fixture}/repo', '//?/D:/repo/../other', '//?/UNC/server', '//?/D:/repo.',
  '//?/D:/repo:stream', '//?/D:/repo//child'].map(windows)) {
  test('不把设备命名空间或非规范扩展路径当工作区：' + value, () => {
    assert.throws(() => createHeadlessSession(request(value), session(value)), /不匹配/);
    assert.throws(() => createContinuationTracker('shared-session', value, seed(value)), /会话或工作区/);
  });
}

test('归档、缺失绑定、会话和版本身份门保持', () => {
  const path = 'D:/repo';
  assert.throws(() => createHeadlessSession(request(path), { ...session(path), archivedAt: 'archived' }), /归档/);
  for (const workspacePath of [undefined, '', '   ']) {
    assert.throws(() => createHeadlessSession(request(path), session(workspacePath)), /不匹配/);
  }
  assert.throws(() => createContinuationTracker('other', path, seed(path)), /会话或工作区/);
  assert.throws(() => createContinuationTracker('shared-session', path, { ...seed(path), version: 2 }), /会话或工作区/);
  assert.doesNotThrow(() => createContinuationTracker('shared-session', '', seed('')));
});
