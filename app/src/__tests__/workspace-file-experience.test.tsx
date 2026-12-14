import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { highlightSyntax } from '../api/syntaxHighlight';
import { fileSyntaxLanguage } from '../api/syntaxLanguage';
import { fileIconKind } from '../components/FileIcon';
import { ComposerToolbar, ComposerSlot } from '../components/ComposerFrame';
import { expandLocalDirectories, fileAncestorPaths } from '../api/localFileTreeActions';
import { validateTextPage } from '../api/textFilePage';
import type { LocalDirectory } from '../api/localFileBrowser';
Object.assign(globalThis, { React });

const decode = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
test('配置文件特殊名称、键值注释及跨行引号无损着色', () => {
  for (const path of ['.env', '.env.beta', '.env.develop', '.constant', 'config.custom']) assert.equal(fileSyntaxLanguage(path), 'dotenv');
  for (const path of ['.env.beta', '.constant', 'app.properties', 'config.custom']) assert.equal(fileIconKind(path), 'settings');
  assert.equal(fileIconKind('.dockerignore'), 'ignore');
  for (const path of ['.gitignore', '.gitattributes', '.gitmodules']) assert.equal(fileIconKind(path), 'git');
  const text = '# synthetic only\r\nexport APP_NAME="sample # name" # comment\nPORT=3306\nMULTI="first\nNOT_KEY=value\nend"\nHTML=<script>never()</script>\n';
  const html = highlightSyntax(text, 'dotenv').html!;
  assert.equal(decode(html), text); assert.doesNotMatch(html, /<script>/);
  for (const token of ['hljs-attr', 'cg-config-equals', 'cg-config-value', 'hljs-comment']) assert.ok(html.includes(token));
  assert.doesNotMatch(html, /hljs-attr">NOT_KEY/);
});
test('彩虹括号按配对层级着色，不扫描字符串注释或正则', () => {
  const text = 'fn({ items: [1, 2] }); // {ignore}\nconst x = "{ignore}"; const r = /[{}]/;';
  const html = highlightSyntax(text, 'javascript').html!;
  assert.equal(decode(html), text);
  for (const level of [0, 1, 2]) assert.equal((html.match(new RegExp('cg-bracket-' + level + '"', 'g')) ?? []).length, 2);
  assert.doesNotMatch(html.match(/hljs-comment">[^<]*/)?.[0] ?? '', /cg-bracket/);
  assert.match(highlightSyntax('([)]', 'javascript').html!, /cg-bracket-unmatched/);
});
test('唯一工具栏稳定分为左右两组，不渲染分隔占位，空上下文不产生内容', () => {
  for (const withContext of [false, true]) {
    const html = renderToStaticMarkup(<ComposerToolbar><ComposerSlot name="shortcuts">附件 / @</ComposerSlot>
      <ComposerSlot name="project">项目</ComposerSlot><span className="cg-composer-divider" />
      <ComposerSlot name="execution">执行</ComposerSlot><ComposerSlot name="context">{withContext && '上下文'}</ComposerSlot>
      <ComposerSlot name="voice">语音</ComposerSlot><ComposerSlot name="models">模型</ComposerSlot><ComposerSlot name="submit">发送</ComposerSlot></ComposerToolbar>);
    assert.equal((html.match(/cg-composer-group /g) ?? []).length, 2); assert.doesNotMatch(html, /cg-composer-divider/);
    assert(html.indexOf('cg-composer-left') < html.indexOf('ctrl-project')); assert(html.indexOf('ctrl-project') < html.indexOf('cg-composer-right'));
    assert(html.indexOf('ctrl-execution') < html.indexOf('ctrl-voice')); assert(html.indexOf('ctrl-models') < html.indexOf('ctrl-submit'));
  }
});
const directory = (path: string, children: string[]): LocalDirectory => ({ path, omitted: false,
  entries: children.map(name => ({ name, path: path ? path + '/' + name : name, directory: true })) });
test('展开队列复用缓存、限制遍历并响应取消；路径祖先兼容两种分隔符', async () => {
  assert.deepEqual(fileAncestorPaths('a/b/c.ts'), ['a', 'a/b']); assert.deepEqual(fileAncestorPaths('a\\b\\c.ts'), ['a', 'a\\b']);
  let calls = 0;
  const root = directory('', ['a', 'b']);
  const result = await expandLocalDirectories(root, { a: directory('a', ['child']) }, async path => { calls++; return directory(path, []); }, () => false, 2);
  assert.equal(calls, 1); assert.equal(result?.limited, true); assert.deepEqual([...result!.expanded], ['a', 'b']);
  let cancel = false;
  assert.equal(await expandLocalDirectories(root, {}, async path => { cancel = true; return directory(path, []); }, () => cancel), undefined);
});
test('转码分页按原始字节结束位置验收，兼容旧 UTF-8 回执且拒绝无进展', () => {
  const page = { text: '中文', offset: 0, end: 6, next: null, totalBytes: 6, revision: 'a'.repeat(64), encoding: 'UTF-16LE' };
  assert.equal(validateTextPage(page, { offset: 0 }), page);
  for (const value of [{ ...page, end: 1 }, { ...page, end: 0, next: 0 }, { ...page, end: undefined }, { ...page, encoding: 'fake' }]) {
    assert.throws(() => validateTextPage(value, { offset: 0 }));
  }
});
