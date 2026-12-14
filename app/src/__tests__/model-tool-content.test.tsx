import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitModelToolContent, type ToolTextBlock } from '../lib/modelToolContent';
import { maskModelTextLiterals } from '../lib/modelTextProtection';
import { splitThinkingContent, thinkingDisplayText } from '../lib/thinkingContent';
import { assertNativeToolCalls } from '../api/toolCallContract';
const { AssistantContent } = await import('../components/AssistantContent');
const { ReasoningMarkdown } = await import('../components/ReasoningMarkdown');
const blocks = (text: string) => splitModelToolContent(text).segments.filter((s): s is ToolTextBlock => s.kind === 'tool');
const code = "it.each(Array.from({ length: 4 }, (_, index) => ({ index })))('WEBP 码流类型第$index字节高位变化不得冒充 VP8', () => {});";

test('截图中畸形name参数和未加围栏源码隔离，值完整保留，正文顺序不变', () => {
  const text = `开始<name="content" string="true">${code}</name><name="path" string="true">frontend/electron/provider-image-chat-signature.test.ts</name>结束`;
  const parsed = splitModelToolContent(text);
  assert.deepEqual(parsed.segments.map(s => s.kind), ['text', 'tool', 'text']);
  assert.deepEqual(blocks(text).flatMap(s => s.fields), [{ name: 'content', value: code },
    { name: 'path', value: 'frontend/electron/provider-image-chat-signature.test.ts' }]);
  assert.equal(parsed.pending, false);
  const html = renderToStaticMarkup(<AssistantContent text={text} />);
  assert.ok(html.includes('开始') && html.includes('结束') && html.includes('模型工具格式异常') && html.includes('未执行'));
  assert.ok(!html.includes('WEBP') && !html.includes('name=') && !html.includes('model-tool-body'));
  assert.ok(!/<details[^>]*\sopen/.test(html));
  assert.equal(parsed.segments.map(s => s.text).join(''), text, '只调整展示，不改签名与历史原文');
});

test('DeepSeek DSML、标准XML、function/parameter变体与多调用均分流', () => {
  for (const text of [
    '<tool_call>{"name":"write_file","arguments":{"path":"a.ts"}}</tool_call>',
    '<function=write_file><parameter=path>a.ts</parameter><parameter=content>const n = 1;</parameter></function>',
    '<function_calls><invoke name="write_file"><parameter name="path" string="true">a.ts</parameter></invoke></function_calls>',
    '<｜DSML｜function_calls><｜DSML｜invoke name="write_file"><｜DSML｜parameter name="path" string="true">a.ts</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
    '<|DSML|invoke name="read_file"><|DSML|parameter name="path">a.ts</|DSML|parameter></|DSML|invoke>',
    "<FUNCTION='read_file'><PARAMETER='path'>a.ts</PARAMETER></FUNCTION>",
    '<tool_use name="read_file"><parameter name="path">a.ts</parameter></tool_use>',
    '<function_calls>\n    <invoke name="read_file">\n        <parameter name="path">a.ts</parameter>\n    </invoke>\n</function_calls>',
    '<invoke name="read_file"><arguments><parameter name="path">a.ts</parameter></arguments></invoke>',
  ]) {
    const result = splitModelToolContent(text);
    assert.equal(result.segments.length, 1, text);
    assert.equal(result.segments[0].kind, 'tool', text);
    assert.equal(result.pending, false, text);
    assert.ok(blocks(text)[0].fields.some(field => field.value.includes('a.ts')), text);
    assert.throws(() => assertNativeToolCalls(text, 0, 1), /NON_NATIVE_TOOL_CALL/, text);
  }
  assert.equal(blocks('<tool_call>{}</tool_call>\n正文\n<tool_call>{}</tool_call>').length, 2);
  assert.deepEqual(blocks('<invoke name="read_file"></invoke>')[0].fields, []);
});

test('任意流式分片、属性未闭合与缺少尾标签不会闪出字段或源码', () => {
  for (const text of ['<name="path" string="true">a.ts</name>', '<function=write_file><parameter=content>const a = 1;</parameter></function>',
    '<｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">a.ts</｜DSML｜parameter></｜DSML｜invoke>']) {
    for (let end = 1; end <= text.length; end++) {
      const result = splitModelToolContent(text.slice(0, end), true);
      const visible = result.segments.filter(s => s.kind === 'text').map(s => s.text).join('');
      assert.equal(visible, '', `${text.slice(0, end)} => ${visible}`);
    }
  }
  assert.equal(blocks('<name="path" string="true">a.ts')[0].pending, true);
  assert.equal(blocks('<name="path" string="true">a.ts')[0].fields[0].value, 'a.ts');
  assert.equal(splitModelToolContent('正文<par', true).pending, true);
  assert.equal(splitModelToolContent('a < b', true).segments[0].text, 'a < b');
  assert.equal(splitModelToolContent('正文<par').segments[0].text, '正文<par');
  assert.equal(splitModelToolContent('').segments.length, 0);
  for (const text of ['<thi', '<na', '<name="pa', '<｜DSM', '<｜DSML｜invoke name="read_file">']) {
    const html=renderToStaticMarkup(<ReasoningMarkdown text={text} live />);
    assert.ok(!html.includes('&lt;') && !html.includes('name='), '已展开的原生思考半标签泄漏：'+text);
  }
});

test('参数中的思考/HTML/Markdown只是代码值，不变成摘要、链接、图片或脚本', () => {
  const value = '<thinking>源码字符串</thinking>\n<script>alert(1)</script>\n![x](https://example.invalid/x)\n**a****b**';
  const raw = `<invoke name="write_file"><parameter name="content">${value}</parameter></invoke>`;
  assert.deepEqual(blocks(raw)[0].fields, [{ name: 'content', value }]);
  assert.deepEqual(splitThinkingContent(raw).segments.map(s => s.kind), ['text']);
  assert.equal(thinkingDisplayText(raw), raw);
  assert.equal(blocks('<parameter name="content">\n    保留缩进\n\n</parameter>')[0].fields[0].value, '\n    保留缩进\n\n');
  const literal = '<invoke name="write_file"><parameter name="content">const tag = \'<name="path">\';</parameter></invoke>';
  assert.equal(blocks(literal)[0].fields[0].value, 'const tag = \'<name="path">\';');
  assert.equal(splitThinkingContent(`<think>说明${raw}继续检查</think>结论`).segments[0].text, `说明${raw}继续检查`);
  for (const Component of [AssistantContent, ReasoningMarkdown]) {
    const html = renderToStaticMarkup(<Component text={raw} />);
    assert.ok(html.includes('模型工具格式异常') && !html.includes('源码字符串') && !html.includes('<script') && !html.includes('<img'));
  }
});

test('代码/转义/引用围栏中的协议示例不误吞，也不触发执行协议错误', () => {
  const example = '<name="path" string="true">a.ts</name><tool_call>{}</tool_call>';
  for (const text of [`\`${example}\``, `\`\`a\`${example}\`\``, '```xml\n' + example + '\n```', '~~~xml\n' + example + '\n~~~',
    '> ```xml\n> ' + example + '\n> ```', '    ' + example, '\t' + example, '\\<name="path" string="true">a.ts\\</name>',
    '```xml\n' + example, '普通 HTML <div>正文</div>', '<function>普通元素</function>', 'a < b && c > d', '正文无标签',
    '```json\n{"tool_calls":[]}\n```']) {
    assert.deepEqual(splitModelToolContent(text).segments, [{ kind: 'text', text }], text);
    assert.doesNotThrow(() => assertNativeToolCalls(text, 0, 1), text);
    assert.equal(maskModelTextLiterals(text).length, text.length, '索引不能变化');
  }
  assert.equal(blocks('    示例\n\n<name="path">a.ts</name>').length, 1);
  assert.equal(blocks('```xml\n示例\n```\n<name="path">a.ts</name>').length, 1);
});

test('孤立闭合与缺失参数闭合保留异常提示，原生工具/无工具请求不被正文诊断阻断', () => {
  for (const text of ['正文</parameter>结尾', '<function=x><parameter=path>a.ts</function>', '<name="path">a.ts<name="content">内容',
    '<tool_call><tool_call>{}</tool_call></tool_call>', '<function=x', '<invoke name="read_file">']) {
    assert.ok(blocks(text).length, text);
    assert.doesNotThrow(() => assertNativeToolCalls(text, 1, 1));
    assert.doesNotThrow(() => assertNativeToolCalls(text, 0, 0));
    assert.equal(splitModelToolContent(text).segments.map(s => s.text).join(''), text);
  }
});
