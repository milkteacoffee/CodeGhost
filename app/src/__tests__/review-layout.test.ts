// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitReview, reviewFeedback, type ReviewLine } from '../lib/reviewLayout';

const rows: ReviewLine[] = [
  {kind:'meta', oldLine:null, newLine:null},
  {kind:'hunk', oldLine:null, newLine:null},
  {kind:'del', oldLine:2, newLine:null},
  {kind:'del', oldLine:3, newLine:null},
  {kind:'add', oldLine:null, newLine:2},
  {kind:'ctx', oldLine:4, newLine:3},
  {kind:'hunk', oldLine:null, newLine:null},
  {kind:'add', oldLine:null, newLine:18},
];
test('不同长度的替换块按原始索引配对，保留上下文、元数据和分段', () => {
  assert.deepEqual(splitReview(rows), [
    {header:0},{header:1},{left:2,right:4},{left:3,right:undefined},
    {left:5,right:5},{header:6},{left:undefined,right:7},
  ]);
  assert.deepEqual(splitReview([]), []);
  assert.throws(() => splitReview([{kind:'unknown'} as unknown as ReviewLine]), TypeError);
});
test('仅提供有效批注，保留多行缩进、顺序和审查范围', () => {
  const notes = new Map([[7,'  第二处\n继续 '],[0,'header'],[3,'删除原因'],[4,' '],[9,'stale']]);
  assert.equal(reviewFeedback('a.ts', undefined, rows, notes), '### a.ts（任务变更）\n- 原行 3 · 删除原因\n- 新行 18 · 第二处\n  继续');
  assert.match(reviewFeedback('a\nb', true, rows, notes), /^### a b（已暂存）/);
  assert.match(reviewFeedback('a', false, rows, notes), /^### a（未暂存）/);
  assert.equal(reviewFeedback('a', false, rows, new Map([[4,' ']])), '');
});
