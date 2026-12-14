import assert from 'node:assert/strict';
import test from 'node:test';
import { draftWorkspaceSelection, resolveWorkspacePath } from '../api/workspacePreferences';

test('明确选择项目后才激活项目草稿，清除后回到普通目录解析', () => {
  const selected = draftWorkspaceSelection(' D:/fixture/project ');
  assert.deepEqual(selected, { draftKind: 'project', draftWorkspacePath: 'D:/fixture/project' });
  assert.equal(resolveWorkspacePath({ hasSession: false, ...selected, defaultWorkspacePath: 'D:/fixture/Chats' }).path, 'D:/fixture/project');
  const cleared = draftWorkspaceSelection(' ');
  assert.deepEqual(cleared, { draftKind: 'default', draftWorkspacePath: '' });
  assert.equal(resolveWorkspacePath({ hasSession: false, ...cleared, defaultWorkspacePath: 'D:/fixture/Chats' }).path, 'D:/fixture/Chats');
});

test('分类切换不重新创建草稿，不修改会话身份、附件或执行偏好', () => {
  for (const path of ['', '/tmp/project', 'D:/项目/示例']) {
    const patch = draftWorkspaceSelection(path);
    for (const key of ['draftRevision', 'sessionId', 'attachments', 'references', 'exec', 'model']) assert.equal(key in patch, false);
  }
});
