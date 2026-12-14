import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { FilePreviewLayout } from '../components/FilePreviewLayout';
import { ChatFileDialog } from '../components/ChatFileDialog';

Object.assign(globalThis, { React });

test('空停靠布局保留对话与唯一预览宿主，不建立模态或遮罩', () => {
  const html = renderToStaticMarkup(<FilePreviewLayout><main>原对话与草稿</main></FilePreviewLayout>);
  assert.match(html, /cg-file-preview-primary"><main>原对话与草稿/);
  assert.equal((html.match(/data-file-preview-dock/g) || []).length, 1);
  assert.doesNotMatch(html, /aria-modal|role="dialog"|overlay|inert/);
});

test('服务端无DOM时不向对话插入独立文件浮层，浏览器挂载后使用右侧宿主', () => {
  const html = renderToStaticMarkup(<ChatFileDialog path={'src/<unsafe>.java'} onClose={() => {}}>
    <pre>保留原文件内容</pre>
  </ChatFileDialog>);
  assert.equal(html, '');
  assert.doesNotMatch(html, /aria-modal|role="dialog"|overlay|inert/);
});

test('空路径不假设浏览器环境，缺宿主不在聊天正文渲染预览', () => {
  const html = renderToStaticMarkup(<ChatFileDialog path="" onClose={() => {}}><pre /></ChatFileDialog>);
  assert.equal(html, '');
  assert.doesNotMatch(html, /专注文件|恢复文件与对话并排/);
});
