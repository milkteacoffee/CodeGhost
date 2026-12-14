import './ssr-css-loader';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import test from 'node:test';
Object.assign(globalThis, { React });
const { ReviewVerification } = await import('../components/ReviewVerification');

test('缺失、失败、未运行和历史通过均不为当前差异冒称验证通过', () => {
  for (const status of [undefined, 'passed', 'failed', 'not-run'] as const) {
    const html = renderToStaticMarkup(<ReviewVerification verification={status ? { status } : undefined} />);
    assert.doesNotMatch(html, /差异展示不代表验证通过|不代表当前全部改动/, '技术边界说明按需查看');
    assert.match(html, /role="note"/);
    assert.match(html, /<details[^>]*><summary>/, '检查详情默认折叠');
    if (status === 'passed') assert.match(html, /查看检查结果/);
    if (status === 'failed') assert.match(html, /检查未通过/);
    assert.doesNotMatch(html, /当前改动已验证|所有文件已验证/);
  }
});
