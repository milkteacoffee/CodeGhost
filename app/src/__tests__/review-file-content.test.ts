import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const { ReviewFileWindow } = await import('../components/ReviewFileWindow');
const { ReviewTextContent } = await import('../components/ReviewFileContent');
import { loadReviewFileContent, reviewFilePreview } from '../api/reviewFileContent';

test('文件内容保留空文件、空行与中文，预览有行数和字符上限', () => {
  assert.deepEqual(reviewFilePreview(''), { lines: [''], truncated: false });
  assert.deepEqual(reviewFilePreview('中文\r\n\r\n最后一行'), { lines: ['中文', '', '最后一行'], truncated: false });
  assert.equal(reviewFilePreview('a\n'.repeat(2_000)).lines.length, 2_000);
  assert.equal(reviewFilePreview('a\n'.repeat(2_000)).truncated, true);
  assert.equal(reviewFilePreview('x'.repeat(256 * 1024)).truncated, false);
  assert.equal(reviewFilePreview('x'.repeat(256 * 1024 + 1)).truncated, true);
});

test('读取严格传递项目路径，保留错误并限制等待时间', async () => {
  const request = { path: 'src/main.ts', workspacePath: 'D:/isolated-project' };
  const calls: unknown[][] = [];
  assert.equal(await loadReviewFileContent(request, { read: async (...args) => { calls.push(args); return 'contents'; }, timeoutMs: 100 }), 'contents');
  assert.deepEqual(calls, [[request.path, request.workspacePath]]);
  await assert.rejects(loadReviewFileContent(request, { read: async () => { throw new Error('拒绝越界'); }, timeoutMs: 100 }), /拒绝越界/);
  await assert.rejects(loadReviewFileContent(request, { read: () => { throw new Error('同步失败'); }, timeoutMs: 100 }), /同步失败/);
  let finish!: (text: string) => void;
  const timed = loadReviewFileContent(request, { read: () => new Promise(resolve => { finish = resolve; }), timeoutMs: 5 });
  await assert.rejects(timed, /超时/);
  finish('late');
  await assert.rejects(timed, /超时/);
});

test('无桌面宿主时不创建浮窗，文本预览可安全服务端渲染', () => {
  Object.assign(globalThis, { React: { createElement, Fragment } });
  assert.equal(renderToStaticMarkup(createElement(ReviewFileWindow, { path: 'src/a.ts', baseline: 'fixture', onClose: () => {}, children: 'hidden' })), '');
  const html = renderToStaticMarkup(createElement(ReviewTextContent, { text: '<script>not executable</script>\n', truncated: true }));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /仅展示部分内容/);
  assert.equal(renderToStaticMarkup(createElement(ReviewTextContent, { text: '' })).includes('review-content-line'), true);
});
