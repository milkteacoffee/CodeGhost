import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionProjectOptions } from '../api/sessionProjects';

test('项目选择合并已有项目与最近目录，不把普通聊天目录自动当项目', () => {
  assert.deepEqual(sessionProjectOptions([
    { workspaceKind: 'default', workspacePath: 'D:/chat' },
    { workspaceKind: 'project', workspacePath: 'D:/Demo' },
    { workspaceKind: 'project', workspacePath: 'd:\\demo\\' },
    { workspaceKind: 'project' },
    {},
  ], ['', 'D:/Demo/', 'E:/Other']), [{ path: 'D:/Demo', name: 'Demo' }, { path: 'E:/Other', name: 'Other' }]);
  assert.deepEqual(sessionProjectOptions([], []), []);
  assert.deepEqual(sessionProjectOptions([], ['/Users/dev/Project', 'D:/']), [{ path: '/Users/dev/Project', name: 'Project' }, { path: 'D:/', name: 'D:' }]);
});
