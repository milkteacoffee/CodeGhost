import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { unified } from 'unified';
import type { Root } from 'mdast';
import { createHistoryMarkdownCache, HistoryMarkdownContext } from '../components/historyMarkdownCache';
const { ResponseMarkdown } = await import('../components/ResponseMarkdown');
const { MessageList, AssistantConclusion } = await import('../components/MessageList');

function render(cache: ReturnType<typeof createHistoryMarkdownCache>, text: string, live = false, tree?: Root) {
  return renderToStaticMarkup(createElement(HistoryMarkdownContext.Provider, { value: cache },
    createElement(ResponseMarkdown, { text, live, tree })));
}

test('再次挂载只解析一次原文，表格、复制、语义增强与链接安全保持一致', t => {
  const cache = createHistoryMarkdownCache();
  const parsed = t.mock.method(Object.getPrototypeOf(unified()), 'parse');
  const source = '读取 `src/Chat.tsx`，结果见 example.com\n\n|列|\n|---|\n|结果|\n\n```\n代码\n```\n\n<script>x</script>\n\n[x](javascript:alert)';
  const first = render(cache, source);
  assert.equal(render(cache, source), first);
  assert.deepEqual(parsed.mock.calls.map(call => String(call.arguments[0])), [source, '']);
  assert.match(first, /https:\/\/example.com/);
  assert.match(first, /<table>/);
  assert.match(first, /复制代码/);
  assert.doesNotMatch(first, /<script|javascript:/);
  assert.equal(createHistoryMarkdownCache().get(source), undefined);
  assert.match(render(cache, source + '\n\n新增结论'), /新增结论/);
  assert.equal(String(parsed.mock.calls.at(-1)!.arguments[0]), source + '\n\n新增结论');
});

test('消息列表子树中的用户与助手正文共用缓存，重新挂载列表后释放', t => {
  const parsed = t.mock.method(Object.getPrototypeOf(unified()), 'parse');
  const text = '共享正文';
  const list = createElement(MessageList, null,
    createElement(ResponseMarkdown, { text, key: 'user', fold: true }),
    createElement(AssistantConclusion, { text, key: 'assistant' }),
  );
  renderToStaticMarkup(list);
  renderToStaticMarkup(list);
  assert.deepEqual(parsed.mock.calls.map(call => String(call.arguments[0])), [text, '', text, '']);
});

test('流式正文和传入的语法树都跳过缓存读写', t => {
  const cache = createHistoryMarkdownCache();
  const reads = t.mock.method(cache, 'get');
  const writes = t.mock.method(cache, 'store');
  assert.match(render(cache, '临时正文', true), /临时正文/);
  assert.match(render(cache, '原文', false, { type: 'root', children: [{ type: 'text', value: '预解析正文' }] }), /预解析正文/);
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(writes.mock.callCount(), 0);
});

test('超过容量时逐出最久未使用的条目，过大的正文和语法树仍完整展示', () => {
  const cache = createHistoryMarkdownCache();
  const tree: Root = { type: 'root', children: [] };
  for (let i = 0; i < 256; i++) cache.store(String(i), tree);
  assert.equal(cache.get('0'), tree);
  cache.store('256', tree);
  assert.equal(cache.get('1'), undefined);
  assert.equal(cache.get('0'), tree);
  for (const source of ['字'.repeat(16_385), '*字* '.repeat(520)]) {
    const text = source + '末尾';
    assert.match(render(cache, text), /末尾/);
    assert.equal(cache.get(text), undefined);
  }
  assert.equal(cache.get('0'), tree);
  for (let i = 0; i < 17; i++) cache.store('字'.repeat(16_000) + i, tree);
  assert.equal(cache.get('0'), undefined);
});
