import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ComposerEdits } from '../api/composerEdits';
import { navigatePromptHistory } from '../api/promptHistory';
import type { AttachmentData } from '../api/attachments';

const caret = (start: number) => ({ start, end: start });
const image = (path: string): AttachmentData => ({ name: path, path, kind: 'image', mime: 'image/png', size: 3, content: 'AQID' });

test('图文粘贴和附件调序各只撤销一步，恢复原选区并共享原始数据', () => {
  const first = image('A.png'), second = image('B.png');
  const edits = new ComposerEdits({ draft: 'ab', attachments: [] }, { start: 0, end: 1 });
  edits.record({ draft: '修改b', attachments: [first, second] }, caret(2));
  edits.record({ draft: '修改b', attachments: [second, first] }, caret(2));
  const original = edits.move(false)!;
  assert.equal(original.attachments![0], first);
  const before = edits.move(false)!;
  assert.deepEqual([before.draft, before.start, before.end, before.attachments], ['ab', 0, 1, []]);
  assert.equal(edits.move(false), undefined);
  assert.equal(edits.move(true)!.attachments![1], second);
  assert.equal(edits.move(true)!.attachments![1], first);
  assert.equal(edits.move(true), undefined);
});

test('连续键入合并，移动光标、新输入与粘贴分开并截断旧重做分支', () => {
  const edits = new ComposerEdits({ draft: '' }, caret(0));
  edits.record({ draft: 'a' }, caret(1), 'insertText', 0);
  edits.record({ draft: 'ab' }, caret(2), 'insertText', 100);
  edits.select(caret(0));
  edits.record({ draft: 'cab' }, caret(1), 'insertText', 200);
  edits.record({ draft: 'cdab' }, caret(2), 'insertFromPaste', 210);
  assert.equal(edits.move(false)!.draft, 'cab');
  assert.equal(edits.move(false)!.draft, 'ab');
  assert.equal(edits.move(false)!.draft, '');
  edits.record({ draft: 'd' }, caret(1), 'insertText', 250);
  assert.equal(edits.canRedo, false);
  assert.equal(edits.canUndo, true);
});

test('两次中文选词各自合并候选过程', () => {
  const edits = new ComposerEdits({ draft: '' }, caret(0));
  edits.record({ draft: 'ni' }, caret(2), 'insertCompositionText', 0);
  edits.record({ draft: '你' }, caret(1), 'insertCompositionText', 5000);
  edits.breakGroup();
  edits.record({ draft: '你hao' }, caret(4), 'insertCompositionText', 5020);
  edits.record({ draft: '你好' }, caret(2), 'insertCompositionText', 6100);
  assert.equal(edits.move(false)!.draft, '你');
  assert.equal(edits.move(false)!.draft, '');
});

test('附件槽和正文未变化时重绘不增加撤销记录，历史有界', () => {
  const slot = { data: image('A.png') };
  const edits = new ComposerEdits({ draft: '', extras: [slot] }, caret(0));
  edits.record({ draft: '', extras: [slot] }, caret(0));
  assert.equal(edits.canUndo, false);
  for (let i = 0; i < 110; i++) edits.record({ draft: String(i), extras: [slot] }, caret(1));
  for (let i = 0; i < 80; i++) assert.equal(edits.move(false)!.extras![0], slot);
  assert.equal(edits.canUndo, false);
});

test('Alt 方向键允许从多行草稿回看并恢复，保留选区不误覆盖', () => {
  const nav = { history: ['旧\n消息'], cursor: { index: -1, draft: '' }, draft: '一\n二',
    key: 'ArrowUp', explicit: true, selectionStart: 3, selectionEnd: 3 };
  assert.equal(navigatePromptHistory({ ...nav, selectionStart: 0 }), undefined);
  const previous = navigatePromptHistory(nav)!;
  assert.equal(previous.value, '旧\n消息');
  assert.equal(navigatePromptHistory({ ...nav, key: 'ArrowDown', selectionStart: 0, selectionEnd: 0,
    draft: previous.value, cursor: previous.cursor })!.value, nav.draft);
});
