import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compareInlineText, inlineDiffRows } from '../lib/inlineDiff';
import { InlineDiffText } from '../components/InlineDiffText';

test('字符比较只标记多处修改，保留中文、空格及emoji原文', () => {
  const before = 'const 名称 = "旧🙂", count = 12;', after = 'const 名称 = "新🙃", count = 15;';
  const pair = compareInlineText(before, after);
  assert.equal(pair.before!.map(segment => segment.text).join(''), before);
  assert.equal(pair.after!.map(segment => segment.text).join(''), after);
  assert.equal(pair.before!.filter(segment => segment.changed).map(segment => segment.text).join(''), '旧🙂2');
  assert.equal(pair.after!.filter(segment => segment.changed).map(segment => segment.text).join(''), '新🙃5');
});
test('空行、仅插入／删除、相同行及公共首尾边界', () => {
  assert.deepEqual(compareInlineText('same', 'same'), { work: 0 });
  assert.deepEqual(compareInlineText('', '🙂').after, [{ text: '🙂', changed: true }]);
  assert.deepEqual(compareInlineText('old', '').before, [{ text: 'old', changed: true }]);
  const pair = compareInlineText('a = 1;', 'a += 1;');
  assert.deepEqual(pair.before, [{ text: 'a = 1;', changed: false }]);
  assert.deepEqual(pair.after, [{ text: 'a ', changed: false }, { text: '+', changed: true }, { text: '= 1;', changed: false }]);
  assert.ok(compareInlineText('abc', 'bca').work > 0);
});
test('字符工作量／长行受限，超限不截原文或伪造范围', () => {
  assert.deepEqual(compareInlineText('x'.repeat(2049), 'y'), { work: 0 });
  assert.deepEqual(compareInlineText('a', 'b'.repeat(2049)), { work: 0 });
  assert.deepEqual(compareInlineText('x'.repeat(257), 'y'.repeat(257)), { work: 0 });
  assert.deepEqual(compareInlineText('ab', 'cd', 3), { work: 0 });
  assert.ok(compareInlineText('ab', 'cd', 4).before);
});
test('连续替换块对应比较，独立增删与不等行数不冒充逐行配对', () => {
  const rows = [{ kind: 'hunk', text: '@@' }, { kind: 'del', text: 'old' }, { kind: 'add', text: 'new' },
    { kind: 'ctx', text: 'same' }, { kind: 'add', text: 'extra' }, { kind: 'hunk', text: '@@' },
    { kind: 'del', text: 'one' }, { kind: 'add', text: 'two' }, { kind: 'add', text: 'three' }];
  const result = inlineDiffRows(rows);
  assert.ok(result[1]); assert.ok(result[2]);
  for (const index of [0, 3, 4, 5, 6, 7, 8]) assert.equal(result[index], undefined);
  assert.deepEqual(inlineDiffRows([]), []);
  const many = Array.from({ length: 20 }, () => [{ kind: 'del', text: 'a'.repeat(256) }, { kind: 'add', text: 'b'.repeat(256) }]).flat();
  const limited = inlineDiffRows(many);
  assert.ok(limited[0]); assert.equal(limited.at(-1), undefined);
});
test('行内渲染转义代码，不添加可复制的符号或执行HTML', () => {
  const text = '<script>alert("x")</script>';
  const html = renderToStaticMarkup(<InlineDiffText text={text} segments={[{ text, changed: true }]} />);
  assert.match(html, /class="cg-diff-changed"/); assert.doesNotMatch(html, /<script>/);
  assert.equal(renderToStaticMarkup(<InlineDiffText text="普通原文" />), '普通原文');
  assert.equal(renderToStaticMarkup(<InlineDiffText text="ab" segments={[{ text: 'a', changed: false }, { text: 'b', changed: false }]} />), 'ab');
});
