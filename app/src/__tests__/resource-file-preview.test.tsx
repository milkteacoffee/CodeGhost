import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadMarkdownPreview, previewFileType, previewResourcePath, MAX_MARKDOWN_PREVIEW_BYTES } from '../api/filePreviewPresentation';
import { ResourceFilePreview } from '../components/ResourceFilePreview';
import type { TextFilePage } from '../api/textFilePage';
import { markdownPages } from '../api/filePreviewPresentation';

test('长文分页保留全文、围栏内空行与跨页中文，不按字节截断', () => {
  const code = '~~~~ts\r\n' + '代码😀\r\n\r\n'.repeat(4000) + '~~~~\r\n';
  const source = '# 首段\n\n' + '开头\n\n'.repeat(5500) + code + '\n' + '后文\n\n'.repeat(120000) + '# 结束';
  const pages = markdownPages(source);
  assert.ok(pages.length > 5);
  assert.equal(pages.join(''), source);
  assert.ok(pages.some(value => value.includes(code)));
  assert.equal(markdownPages('短文').length, 1);
});

const hash = 'a'.repeat(64);
const page = (text: string, offset = 0, totalBytes = Buffer.byteLength(text), next: number | null = null): TextFilePage =>
  ({ text, offset, totalBytes, next, revision: hash });

test('Markdown与Office按类型识别，未知/伪后缀继续源码模式', () => {
  for (const path of ['doc.MD', 'dir/a.markdown', 'a.mdown', 'a.mkd']) assert.equal(previewFileType(path), 'markdown');
  for (const path of ['a.docx', 'a.doc', 'a.xlsx', 'a.pptx', 'a.PDF', 'a.odt', 'a.rtf']) assert.equal(previewFileType(path), 'document');
  for (const path of ['a.ts', 'a.md.exe', '.gitignore', 'binary', '']) assert.equal(previewFileType(path), 'text');
});

test('完整Markdown同一修订拼接多页，中文按字节读取，单次读取不重复', async () => {
  const first = '# 标题\n', second = '\n|列|值|\n|---|---|\n|a|b|';
  const boundary = Buffer.byteLength(first), total = boundary + Buffer.byteLength(second); let calls = 0;
  const result = await loadMarkdownPreview(async request => {
    calls++; if (!request.offset) { assert.equal(request.revision, undefined); return page(first, 0, total, boundary); }
    assert.equal(request.offset, boundary); assert.equal(request.revision, hash); return page(second, boundary, total);
  });
  assert.equal(calls, 2); assert.deepEqual(result, { text: first + second, tooLarge: false });
  assert.deepEqual(await loadMarkdownPreview(async () => page('')), { text: '', tooLarge: false });
  const exact = await loadMarkdownPreview(async request => page('a'.repeat(32 * 1024), request.offset, MAX_MARKDOWN_PREVIEW_BYTES,
    request.offset + 32 * 1024 === MAX_MARKDOWN_PREVIEW_BYTES ? null : request.offset + 32 * 1024));
  assert.equal(exact.text?.length, MAX_MARKDOWN_PREVIEW_BYTES); assert.equal(exact.tooLarge, false);
});

test('大文档只读首帧就回退分页，修订变化/错位/空转/读取失败全部拒绝', async () => {
  let calls = 0;
  assert.deepEqual(await loadMarkdownPreview(async () => { calls++; return page('a', 0, MAX_MARKDOWN_PREVIEW_BYTES + 1, 1); }), { tooLarge: true });
  assert.equal(calls, 1);
  await assert.rejects(loadMarkdownPreview(async () => { throw Error('占用'); }), /占用/);
  await assert.rejects(loadMarkdownPreview(async () => page('a', 1)), /回执无效/);
  await assert.rejects(loadMarkdownPreview(async request => request.offset ? { ...page('b', 1, 2), revision: 'b'.repeat(64) } : page('a', 0, 2, 1)), /回执无效/);
  await assert.rejects(loadMarkdownPreview(async () => page('', 0, 20, 0)), /回执无效/);
});

test('取消文档预览阻止继续分页或采用迟到内容', async () => {
  const stop = new AbortController(); stop.abort();
  await assert.rejects(loadMarkdownPreview(async () => { throw Error('不应读取'); }, stop.signal), /abort/i);
  const during = new AbortController();
  await assert.rejects(loadMarkdownPreview(async () => { during.abort(); return page('done'); }, during.signal), /abort/i);
});

test('本地图片必须显式加载、相对授权根路径，拒绝URL/盘符/越界/控制符', () => {
  assert.equal(previewResourcePath('docs/a.md', '../images/a%20b.png'), 'images/a b.png');
  assert.equal(previewResourcePath('docs\\a.md', '.\\assets\\icon.png'), 'docs/assets/icon.png');
  assert.equal(previewResourcePath('a.md', 'image.png'), 'image.png');
  for (const value of ['https://x.test/a.png', 'data:image/svg+xml,x', '/secret.png', 'C:\\x.png', '../../a.png', '%00.png', '%ZZ', 'a.png?q=x', '']) {
    assert.throws(() => previewResourcePath('docs/a.md', value), /路径/);
  }
});

test('Office不读取二进制文本，原生打开必须显式点击且不可用时明确降级', () => {
  let reads = 0, opens = 0;
  const html = renderToStaticMarkup(<ResourceFilePreview path="report.docx" loadPage={async () => { reads++; return page(''); }}
    onOpenExternal={async () => { opens++; }} />);
  assert.equal(reads, 0); assert.equal(opens, 0); assert.match(html, /用本机默认应用打开/);
  assert.doesNotMatch(html, /iframe|officeapps|<pre/);
  const fallback = renderToStaticMarkup(<ResourceFilePreview path="sheet.xlsx" loadPage={async () => page('')} />);
  assert.match(fallback, /disabled/); assert.match(fallback, /系统文件管理器/);
});
