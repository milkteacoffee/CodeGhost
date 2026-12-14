import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelReasoningOptions } from '../components/ModelReasoningOptions';
import { composerReasoningLabel, composerReasoningOptions } from '../lib/composerReasoning';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { ComposerEditor, ComposerToolbar, ComposerSlot } from '../components/ComposerFrame';
Object.assign(globalThis, { React });

test('模型菜单中的思考设置只提供供应商声明选项，关闭和默认按宿主能力提供', () => {
  const base = { kind: 'effort', levels: ['low', 'high'], canDisable: false };
  assert.deepEqual(composerReasoningOptions(base), ['low', 'high']);
  assert.deepEqual(composerReasoningOptions({ ...base, canDisable: true }, true), ['', 'off', 'low', 'high']);
  assert.deepEqual(composerReasoningOptions({ ...base, kind: 'toggle', canDisable: true }), ['off', 'on']);
  for (const kind of ['none', 'unknown', 'always']) assert.deepEqual(composerReasoningOptions({ ...base, kind }), []);
  assert.equal(composerReasoningLabel(''), '默认'); assert.equal(composerReasoningLabel('', true), 'Default');
  assert.equal(composerReasoningLabel('xhigh'), '超高'); assert.equal(composerReasoningLabel('custom'), 'custom');
  assert.equal(composerReasoningLabel('high', true), 'high');
});

test('未知和固定思考能力只说明状态，运行中的真实档位禁止修改', () => {
  const props = { value: '', onChange: () => assert.fail('渲染不能修改配置') };
  for (const kind of ['none', 'unknown', 'always']) {
    const html = renderToStaticMarkup(<ModelReasoningOptions {...props} capability={{ kind, canDisable: false, levels: [] }} />);
    assert.doesNotMatch(html, /<button/); assert.match(html, /当前模型思考设置/);
  }
  const fixed = renderToStaticMarkup(<ModelReasoningOptions {...props} capability={{ kind: 'always', canDisable: false, levels: [] }} />);
  assert.match(fixed, /始终思考/);
  const busy = renderToStaticMarkup(<ModelReasoningOptions {...props} disabled value="high"
    capability={{ kind: 'effort', canDisable: true, levels: ['high'] }} />);
  assert.match(busy, /disabled/); assert.match(busy, />高</);
});

test('长代码独立折叠，结论正文和表格仍完整，显示真实行数和字符数', () => {
  const code = Array.from({ length: 20 }, (_, index) => `const item${index} = ${index};`).join('\n');
  const markdown = '# 完整结论\n\n结论始终可读\n\n```ts\n' + code + '\n```\n\n结尾结论\n\n|项目|结果|\n|---|---|\n|测试|通过|';
  const html = renderToStaticMarkup(<ResponseMarkdown text={markdown} />);
  assert.match(html, /expandable-code[^>]*data-collapsed="true"/);
  assert.match(html, /20行/); assert.ok(html.includes(code.length.toLocaleString() + '字符'));
  assert.match(html, /const item19 = 19/); assert.match(html, /复制代码/);
  assert.match(html, /结尾结论/); assert.match(html, /<table>/);
  assert.equal((html.match(/data-collapsed="true"/g) ?? []).length, 1);
  assert.doesNotMatch(renderToStaticMarkup(<ResponseMarkdown text={'```\nshort\n```'} />), /data-collapsed="true"/);
});

test('两端恢复正文和单行工具栏，上下文紧邻发送，不再重复思考入口', () => {
  const html = renderToStaticMarkup(<><ComposerEditor aria-label="任务输入框" />
    <ComposerToolbar><ComposerSlot name="project">项目</ComposerSlot><ComposerSlot name="shortcuts">附件</ComposerSlot>
      <ComposerSlot name="execution">执行</ComposerSlot><ComposerSlot name="models">模型</ComposerSlot>
      <ComposerSlot name="enhance">增强</ComposerSlot><ComposerSlot name="submit">上下文和发送</ComposerSlot></ComposerToolbar></>);
  assert.ok(html.indexOf('<textarea') < html.indexOf('cg-composer-toolbar'));
  assert.doesNotMatch(html, /cg-composer-context|ctrl-reasoning/);
  for (const [first, next] of [['project','shortcuts'],['shortcuts','execution'],['execution','models'],['models','enhance'],['enhance','submit']]) {
    assert.ok(html.indexOf('ctrl-' + first) < html.indexOf('ctrl-' + next));
  }
});
