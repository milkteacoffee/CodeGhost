import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const { AssistantContent } = await import('../components/AssistantContent');
const { ResponseMarkdown } = await import('../components/ResponseMarkdown');
const { ModelMarkdown } = await import('../components/ModelMarkdown');

const longCode = Array.from({ length: 30 }, (_, index) => `const line${index} = ${index};`).join('\n');
const text = '# 完整结论\n\n' + Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 段结论。\n`).join('\n')
  + '\n```typescript\n' + longCode + '\n```\n\n|项目|结果|\n|---|---|\n|验证|通过|\n\n**结尾不能丢失**';

test('模型最终文字与表格完整展示，长代码按最新交互要求单独折叠', () => {
  const html = renderToStaticMarkup(<AssistantContent text={text} />);
  assert.match(html, /expandable-code[^>]*data-collapsed="true"/);
  assert.equal((html.match(/data-collapsed="true"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /展开全部/); assert.match(html, /展开全文（30行/);
  assert.match(html, /<h1[^>]*>完整结论/); assert.match(html, /<table>/);
  assert.match(html, /line29/); assert.match(html, /<strong>结尾不能丢失<\/strong>/);
});

test('思考过程仍收起，正式结论完整；流式未闭合代码不折叠', () => {
  const html = renderToStaticMarkup(<AssistantContent text={'<think>内部过程的摘要</think>\n' + text} />);
  assert.match(html, /展开思考摘要/); assert.doesNotMatch(html, /内部过程的摘要|展开全部/);
  const streaming = renderToStaticMarkup(<AssistantContent text={'```ts\n' + longCode} live />);
  assert.match(streaming, /line29/); assert.doesNotMatch(streaming, /data-collapsed="true"|展开全部/);
});

test('长用户正文仍须显式选择折叠，长代码独立折叠且保留完整 DOM', () => {
  const html = renderToStaticMarkup(<ResponseMarkdown text={text} fold />);
  assert.match(html, /data-collapsed="true"/); assert.match(html, /展开全部/); assert.match(html, /line29/);
  assert.doesNotMatch(renderToStaticMarkup(<ResponseMarkdown text="简短内容" fold />), /展开全部/);
});

test('已展开的过程沿用 Markdown 分段，空正文不制造折叠或多余气泡', () => {
  assert.equal(renderToStaticMarkup(<ModelMarkdown text="" />), '');
  const html = renderToStaticMarkup(<ModelMarkdown text={'**第一步**\n\n- 读取证据\n- 核对结果'} reasoning />);
  assert.match(html, /<strong>第一步<\/strong>/); assert.match(html, /<ul/); assert.doesNotMatch(html, /展开全部/);
});
