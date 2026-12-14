import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSnippet, fileComposerBinding, formatFileSnippet, MAX_FILE_SNIPPET_CHARACTERS } from '../api/fileSnippetReference';

const sample = { binding: fileComposerBinding('session', 'D:/project', 'work'), path: 'D:/project/src/a.xml',
  text: '  <module value="a" />\n  <module value="b" />', side: 'before' as const,
  page: 2, offset: 32768, revision: 'a'.repeat(64), startLine: 2, endLine: 3 };

test('片段追加保留草稿和原代码，页内行号与修改前身份明确', () => {
  const value = appendFileSnippet('只修改这一处', sample);
  assert.ok(value.startsWith('只修改这一处\n\n文件片段："D:/project/src/a.xml"'));
  assert.match(value, /修改前文件 · 第 2 页 · 本页行 2–3 · 页面起始字节 32768/);
  assert.ok(value.includes(sample.text)); assert.ok(value.includes(sample.revision));
});

test('代码围栏、特殊路径和尾换行不会提前逃逸或丢字符', () => {
  const text = '```typescript\nconst value = "<x>";\n````\n';
  const result = formatFileSnippet({ ...sample, path: 'D:/project/"a".ts', text, side: 'current' });
  assert.ok(result.includes('\\"a\\".ts')); assert.ok(result.includes('`````\n' + text + '\n`````'));
  assert.match(formatFileSnippet({ ...sample, side: 'diff' }), /差异选区/);
});

test('空、超长和非法路径拒绝；输入绑定区分会话、目录与宿主', () => {
  for (const changed of [{ text: ' \n' }, { text: 'x'.repeat(MAX_FILE_SNIPPET_CHARACTERS + 1) }, { path: 'a\nb' }]) {
    assert.throws(() => formatFileSnippet({ ...sample, ...changed }));
  }
  assert.ok(formatFileSnippet({ ...sample, text: 'x'.repeat(MAX_FILE_SNIPPET_CHARACTERS) }));
  for (const binding of [fileComposerBinding('other', 'D:/project', 'work'),
    fileComposerBinding('session', 'D:/other', 'work'), fileComposerBinding('session', 'D:/project', 'ide')]) {
    assert.notEqual(binding, sample.binding);
  }
});
test('没有分页时不伪造页码与修订，单行和空草稿保持原文', () => {
  const minimal = { binding: fileComposerBinding(''), path: 'a.ts', text: 'const x = 1;', side: 'current' as const };
  assert.match(appendFileSnippet('', minimal), /^文件片段："a.ts"（当前文件）\n```\nconst x = 1;/);
  assert.match(formatFileSnippet({ ...minimal, startLine: 4 }), /当前文件 · 行 4–4/);
  assert.throws(() => formatFileSnippet({ ...minimal, path: '' }));
});
