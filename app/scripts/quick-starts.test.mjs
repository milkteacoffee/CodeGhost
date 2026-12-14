import assert from 'node:assert/strict';
import { QUICK_STARTS, canStartQuickTask } from '../src/api/quickStarts.ts';
import { containsPastedCredential } from '../src/api/pasteConfig/chatGuard.ts';
import { deriveProjectFolderName } from '../src/api/workspacePreferences.ts';
assert.equal(QUICK_STARTS.length, 6);
assert.equal(new Set(QUICK_STARTS.map(x => x.label)).size, 6);
for (const item of QUICK_STARTS) {
  assert.ok(item.prompt.length > 40 && !/[：:]\s*$/.test(item.prompt), '例子需包含完整任务，不能只是等待用户补充的前缀');
  assert.equal(containsPastedCredential(item.prompt), false);
  assert.ok(deriveProjectFolderName(item.prompt).length > 0);
  const folderName = deriveProjectFolderName(item.label);
  assert.ok(folderName.length <= 24, '快速开始文件夹名应从简短标签生成');
  assert.ok(!folderName.includes('当前项目文件夹') && !folderName.includes('验证'), '文件夹名不能混入执行要求');
}
const ready = { modelReady: true, draft: '', attachments: 0, references: 0, archived: false, busy: false, editing: false };
assert.equal(canStartQuickTask(ready), true);
assert.equal(canStartQuickTask({ ...ready, draft: ' \n ' }), true);
for (const blocked of [{ modelReady: false }, { draft: '我写到一半的需求' }, { attachments: 1 }, { references: 1 }, { archived: true }, { busy: true }, { editing: true }]) {
  assert.equal(canStartQuickTask({ ...ready, ...blocked }), false, '示例不能覆盖草稿或混入附件，也不能向只读/执行中会话发送');
}
console.log('PASS six complete quick starts; credential guard compatibility; draft/attachment/reference/archive/busy/editing protection');
