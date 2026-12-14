import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numberDiffLines } from '../lib/diffLines';

test('unified diff 多块增删行号分别推进，保留上下文和标头', () => {
  const result = numberDiffLines(['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -10,2 +10,2 @@', ' same', '-old', '+new', '@@ -40,0 +42,1 @@', '+created', '\\ No newline at end of file']);
  assert.deepEqual(result.map(line => [line.kind, line.oldLine, line.newLine]), [
    ['meta', null, null], ['meta', null, null], ['meta', null, null], ['hunk', null, null], ['ctx', 10, 10], ['del', 11, null], ['add', null, 11], ['hunk', null, null], ['add', null, 42], ['meta', null, null],
  ]);
});
test('新文件、删除文件、空输入、非diff文本不会编造行号', () => {
  assert.deepEqual(numberDiffLines([]), []);
  assert.equal(numberDiffLines(['+not a diff'])[0].kind, 'meta');
  assert.equal(numberDiffLines(['@@ -0,0 +1 @@', '+first'])[1].newLine, 1);
  assert.equal(numberDiffLines(['@@ -1 +0,0 @@', '-last'])[1].oldLine, 1);
  const multiple = numberDiffLines(['@@ -1 +1 @@', ' x', 'diff --git a/b b/b', '+header', '@@ -8 +9 @@', ' y']);
  assert.equal(multiple[3].oldLine, null);
  assert.equal(multiple[5].newLine, 9);
  const fileLikeCode = numberDiffLines(['@@ -2,2 +2,2 @@', '--- removed text', '+++ inserted text']);
  assert.deepEqual(fileLikeCode.slice(1).map(line => [line.kind, line.oldLine, line.newLine]), [['del', 2, null], ['add', null, 2]]);
});
