import assert from 'node:assert/strict';
import { evaluateParallelStart, normalizeWorkspacePath } from '../api/runScheduler';

assert.equal(normalizeWorkspacePath(' D:\\Projects\\Demo\\ '), 'd:/projects/demo');
assert.equal(normalizeWorkspacePath('//?/D:/Projects/Demo/'), 'd:/projects/demo');
assert.equal(normalizeWorkspacePath('\\\\?\\D:\\Projects\\Demo'), 'd:/projects/demo');
assert.equal(normalizeWorkspacePath('//?/UNC/server/share'), '//server/share');

const active = [
  { key: 'work:a', workspacePath: 'D:\\Projects\\Alpha' },
  { key: 'work:b', workspacePath: 'D:\\Projects\\Beta' },
];

assert.deepEqual(evaluateParallelStart(active, { key: 'work:c', workspacePath: 'D:\\Projects\\Gamma' }), { allowed: true });
assert.equal(evaluateParallelStart(active, { key: 'work:a', workspacePath: 'D:\\Projects\\Gamma' }).reason, 'duplicate-session');
assert.equal(evaluateParallelStart(active, { key: 'work:c', workspacePath: 'd:/projects/alpha/' }).reason, 'workspace-conflict');
assert.equal(evaluateParallelStart(active, { key: 'work:c', workspacePath: 'D:\\Projects\\Gamma' }, 2).reason, 'limit');

console.log('多会话并行调度测试通过');
