import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitThinkingContent, thinkingDisplayText } from '../lib/thinkingContent';
const { AssistantContent } = await import('../components/AssistantContent');
const { ReasoningMarkdown, ReasoningDetails } = await import('../components/ReasoningMarkdown');

test('两种标签、大小写、相邻正文与多个片段按顺序分开，默认折叠', () => {
  for (const name of ['think', 'thinking', 'THINKING']) {
    const text = `开头<${name}>**只读核对**</${name}>提交成功：\n\n- 使用 \`git status\`\n\n<${name}>第二段</${name}>完成`;
    assert.deepEqual(splitThinkingContent(text).segments.map(s => s.kind), ['text', 'thinking', 'text', 'thinking', 'text']);
    const html = renderToStaticMarkup(<AssistantContent text={text} />);
    assert.equal((html.match(/<details/g) || []).length, 2);
    assert.ok(html.includes('<ul>') && html.includes('<code>git status</code>') && html.includes('提交成功'));
    assert.ok(!html.includes('只读核对') && !html.includes('&lt;'+name) && !/<details[^>]*\sopen/.test(html));
    assert.ok(text.includes(`<${name}>`), '不改变原会话文本');
  }
});

test('截图中的空包装、重复闭合与正文粘连可恢复，空卡片不占位', () => {
  assert.deepEqual(splitThinkingContent('<thinking> </thinking>').segments, []);
  assert.deepEqual(splitThinkingContent('<thinking> </thinking>提交前核对\n\n**原断言**。</thinking>提交已完成').segments,
    [{ kind: 'thinking', text: '提交前核对\n\n**原断言**。' }, { kind: 'text', text: '提交已完成' }]);
  assert.deepEqual(splitThinkingContent('<thinking></thinking>普通正文').segments, [{ kind: 'text', text: '普通正文' }]);
  assert.equal(renderToStaticMarkup(<AssistantContent text="<thinking> </thinking>" />), '');
  assert.equal(renderToStaticMarkup(<ReasoningDetails text="<think> </think>" />), '');
  assert.equal(thinkingDisplayText('<think>原生摘要</think>'), '原生摘要');
  assert.ok(renderToStaticMarkup(<ReasoningMarkdown text="<thinking>**检查**</thinking>" />).includes('<strong>检查</strong>'));
});

test('任意字符边界的流式前缀均不泄漏已识别思考，结束缺闭合仍保留完整内容', () => {
  const text = '<thinking>第一段\n\n- 检查 `a.ts`</thinking>最终结果';
  for (let i = 1; i <= text.length; i++) {
    const p = splitThinkingContent(text.slice(0, i), true);
    const body = p.segments.filter(s => s.kind === 'text').map(s => s.text).join('');
    assert.ok(!body.includes('<') && !body.includes('第一段') && !body.includes('检查'), `prefix ${i}: ${body}`);
  }
  assert.equal(splitThinkingContent('<think>未完成\n还有内容').pending, true);
  assert.equal(splitThinkingContent('<think>未完成\n还有内容').segments[0].text, '未完成\n还有内容');
  assert.deepEqual(splitThinkingContent('</thinking>最终结果').segments, [{kind:'text',text:'最终结果'}]);
  assert.equal(splitThinkingContent('前文</think>后文').segments[0].text, '前文\n\n后文');
});

test('行内/围栏/缩进代码、引用围栏与转义标签保留，模型HTML不执行', () => {
  for (const text of ['`<thinking>示例</thinking>`', '``a`<think>x</think>``', '```xml\n<thinking>示例</thinking>\n```',
    '~~~xml\n<think>示例</think>\n~~~', '> ```xml\n> <thinking>x</thinking>\n> ```', '    <thinking>缩进示例</thinking>', '\t<think>缩进示例</think>', '\\<thinking>示例\\</thinking>', '```xml\n<thinking>未闭合示例']) {
    assert.deepEqual(splitThinkingContent(text).segments, [{ kind: 'text', text }], text);
  }
  const raw='<thinking>保持 `<think>示例</think>` 原样</thinking>\n\n<script>alert(1)</script>\n\n![图片](https://example.invalid/never-load.png)';
  const parsed=splitThinkingContent(raw); assert.ok(parsed.segments[0].text.includes('`<think>示例</think>`'));
  const html=renderToStaticMarkup(<AssistantContent text={raw} />);
  assert.ok(!html.includes('<script') && !html.includes('<img') && !html.includes('alert(1)'));
});

test('嵌套/混用包装保留内容，普通比较与用户/成果原文不在清洗范围', () => {
  assert.equal(thinkingDisplayText('<thinking>外层<think>内层</think>结尾</thinking>'), '外层内层结尾');
  for(const text of ['a < b && c > d', '保持 <thinker> 文本', '正文\n\n- 一\n- 二'])assert.deepEqual(splitThinkingContent(text).segments,[{kind:'text',text}]);
});
