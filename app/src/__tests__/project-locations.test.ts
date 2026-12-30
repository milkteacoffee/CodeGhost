import assert from 'node:assert/strict';
import test from 'node:test';
import { applyProjectSelection, MAX_PROJECT_LOCATIONS, projectLocation } from '../api/projectLocations';
import { appendLocalFileReference, splitFileReferences } from '../api/localFileBrowser';
import { fileComposerBinding, formatFileSnippet } from '../api/fileSnippetReference';
import { splitFileSnippetDraft } from '../api/fileSnippetDraft';

const binding = fileComposerBinding('one', 'D:/project', 'work');
test('项目位置统一相对路径，支持根文件、中文、空格和行号', () => {
  assert.equal(projectLocation({ path: 'README.md' }), './README.md');
  assert.equal(projectLocation({ path: './项目 规范.md', line: 2 }), './项目 规范.md:2');
  assert.equal(projectLocation({ path: 'src\\文件 名.ts', line: 1 }), 'src/文件 名.ts:1');
  for (const path of ['', './', '/tmp/a', 'D:\\a', '\\\\server\\a', '../a', 'x/../a', 'x//a', 'a\nb', 'x\0b', 'a'.repeat(4095)]) {
    assert.equal(projectLocation({ path }), '');
  }
  for (const line of [-1, 0, 1.5, Infinity]) assert.equal(projectLocation({ path: 'a.ts', line }), '');
});

test('批量引用保留草稿和片段，重复选择只加一次，命中内容留在本机', () => {
  const old = appendLocalFileReference('请检查', 'src/old.ts');
  const snippet = formatFileSnippet({ binding, path: 'src/old.ts', text: 'existing', side: 'current' });
  const locations = [{ path: 'src\\a.ts', line: 1, text: 'secret preview' }, { path: 'src/a.ts', line: 1 }, { path: 'README' }];
  const next = applyProjectSelection(old + '\n\n' + snippet + '\n', { binding, locations }, binding)!;
  assert.ok(!next.includes('secret preview'));
  const { text, snippets } = splitFileSnippetDraft(next);
  assert.equal(snippets[0].serialized, snippet + '\n');
  assert.deepEqual(splitFileReferences(text), { text: '请检查', paths: ['src/old.ts', 'src/a.ts:1', './README'] });
  assert.equal(applyProjectSelection(next, { binding, locations }, binding), next);
});

test('空选、跨会话、跨项目、跨模式、越界和非法位置均整批拒绝', () => {
  const locations = Array.from({ length: MAX_PROJECT_LOCATIONS }, (_, i) => ({ path: 'a' + i }));
  for (const other of [fileComposerBinding('two', 'D:/project', 'work'), fileComposerBinding('one', 'D:/other', 'work'), fileComposerBinding('one', 'D:/project', 'chat')]) {
    assert.equal(applyProjectSelection('', { binding, locations }, other), undefined);
  }
  assert.equal(splitFileReferences(applyProjectSelection('', { binding, locations }, binding)!).paths.length, MAX_PROJECT_LOCATIONS);
  for (const bad of [[], [...locations, { path: 'extra' }], [locations[0], { path: '../outside' }]]) {
    assert.equal(applyProjectSelection('', { binding, locations: bad }, binding), undefined);
  }
});
