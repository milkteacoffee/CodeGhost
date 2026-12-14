import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSnippet, formatFileSnippet } from '../api/fileSnippetReference';
import { splitFileSnippetDraft, joinFileSnippetDraft } from '../api/fileSnippetDraft';
import { appendLocalFileReference, splitFileReferences } from '../api/localFileBrowser';

const sample = { binding: 'fixture', path: '\\\\?\\D:\\project\\src\\"file".php', text: '  array(\n    "key" => true,\n  );\n',
  side: 'current' as const, page: 2, offset: 32768, revision: 'a'.repeat(64), startLine: 82, endLine: 86 };

test('旧格式草稿投影为文字和胶囊，完整原文、页内范围和修订仍可发送', () => {
  const raw = appendFileSnippet('只修改这里', sample);
  const parsed = splitFileSnippetDraft(raw);
  assert.equal(parsed.text, '只修改这里'); assert.equal(parsed.snippets.length, 1);
  assert.deepEqual(parsed.snippets[0].reference, { ...sample, binding: '' });
  assert.equal(joinFileSnippetDraft(parsed.text, parsed.snippets), raw);
  const edited = joinFileSnippetDraft('新的精准需求', parsed.snippets);
  assert.ok(edited.startsWith('新的精准需求\n\n文件片段：'));
  assert.ok(edited.includes(formatFileSnippet(sample)));
});

test('三个引用独立移除，输入编辑不改代码，正文前后和空草稿保持可用', () => {
  let raw = '正文';
  for (const path of ['a.php', 'b.ts', 'c.xml']) { raw = appendFileSnippet(raw, { ...sample, path }); }
  const parsed = splitFileSnippetDraft(raw);
  assert.equal(parsed.text, '正文'); assert.deepEqual(parsed.snippets.map(item => item.reference.path), ['a.php', 'b.ts', 'c.xml']);
  const remaining = splitFileSnippetDraft(joinFileSnippetDraft('编辑后', parsed.snippets.filter((_, index) => index !== 1)));
  assert.equal(remaining.text, '编辑后'); assert.deepEqual(remaining.snippets.map(item => item.reference.path), ['a.php', 'c.xml']);
  assert.equal(joinFileSnippetDraft(remaining.text, []), '编辑后');
  assert.equal(splitFileSnippetDraft(appendFileSnippet('', sample)).text, '');
  const middle = splitFileSnippetDraft(appendFileSnippet('之前', sample) + '之后');
  assert.equal(middle.text, '之前\n\n之后');
});

test('代码中的路径行、嵌套围栏和看似引用的文本不会被二次提取或丢失', () => {
  const code = '"D:/keep/inside.ts"\n```\n' + formatFileSnippet({ ...sample, text: 'nested', path: 'nested.ts' }) + '\n````';
  const raw = appendLocalFileReference(appendFileSnippet('需求', { ...sample, text: code }), 'D:/real/reference');
  const parsed = splitFileSnippetDraft(raw), files = splitFileReferences(parsed.text);
  assert.deepEqual(files.paths, ['D:/real/reference']); assert.equal(files.text, '需求');
  assert.equal(parsed.snippets.length, 1); assert.equal(parsed.snippets[0].reference.text, code);
});

test('纯文字和不完整或损坏引用不折叠，未分页不伪造页码', () => {
  for (const value of ['', '普通\n文字', '文件片段："bad\\q"（当前文件）\n```\ncode\n```',
    '文件片段："a.ts"（当前文件）\n```\nunfinished', '文件片段：""（当前文件）\n```\ncode\n```',
    '文件片段："a.ts"（当前文件）\n```\n \n```']) {
    assert.deepEqual(splitFileSnippetDraft(value), { text: value, snippets: [] });
  }
  const minimal = splitFileSnippetDraft(formatFileSnippet({ binding: '', path: 'a.ts', text: 'code', side: 'diff' }));
  assert.equal(minimal.snippets[0].reference.page, undefined); assert.equal(minimal.snippets[0].reference.side, 'diff');
  const before = splitFileSnippetDraft(formatFileSnippet({ ...sample, side: 'before' }));
  assert.equal(before.snippets[0].reference.side, 'before');
});
