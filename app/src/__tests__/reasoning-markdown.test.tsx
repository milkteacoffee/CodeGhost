import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatReasoningMarkdown } from '../lib/reasoningMarkdown';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
const { ReasoningMarkdown, ReasoningDetails } = await import('../components/ReasoningMarkdown');

test('截图中的连续加粗标题渲染为独立段落，列表和行内代码沿用正文解析', () => {
  const source = '**Testing helper robustness****Refining request helper****Reviewing cleanup**\n\n- 检查 `src/request.ts`\n- **保留原断言**';
  const markup = renderToStaticMarkup(<ReasoningMarkdown text={source} />);
  for (const title of ['Testing helper robustness', 'Refining request helper', 'Reviewing cleanup', '保留原断言']) {
    assert.ok(markup.includes(`<strong>${title}</strong>`), title);
  }
  assert.ok(markup.includes('<ul>'));
  assert.match(markup, /<code class="md-inline-path">src\/request.ts<\/code>/);
  assert.ok(!markup.includes('****'));
  assert.ok(source.includes('robustness****Refining'), '展示修复不能改写会话原文');
});

test('代码中的星号、转义和未闭合的流式代码保持原文，不执行HTML或外部图片', () => {
  for (const code of ['`a****b`', '``a`****b``', '```text\na****b\n```', '~~~text\na****b\n~~~', '```text\na****b', '\\*\\*a****b', 'a*****b', 'a ~ b', 'a ~~ b', '尾部\\']) {
    assert.equal(formatReasoningMarkdown(code), code, code);
  }
  assert.equal(formatReasoningMarkdown('`a``****b`\n**标题****下一段**'), '`a``****b`\n**标题**\n\n**下一段**');
  assert.equal(formatReasoningMarkdown(''), '');
  assert.equal(formatReasoningMarkdown('**流式标题'), '**流式标题**');
  assert.equal(formatReasoningMarkdown('**流式标题 '), '**流式标题 ');
  assert.equal(formatReasoningMarkdown('** 不是加粗 **'), '** 不是加粗 **');
  const markup = renderToStaticMarkup(<ReasoningMarkdown text={'<script>alert(1)</script>\n\n[链接](javascript:alert%281%29)\n\n![图片](https://example.invalid/tracker.png)'} />);
  assert.ok(!markup.includes('<script') && !markup.includes('javascript:') && !markup.includes('<img'));
});

test('实时与历史思考默认收起，原文未解析挂载，用户按需查看完整摘要', () => {
  for (const live of [true, false]) {
    const markup = renderToStaticMarkup(<ReasoningDetails text={'**保留完整摘要**'.repeat(100)} live={live} />);
    assert.ok(markup.includes('展开思考摘要'));
    assert.doesNotMatch(markup, /最新思考/);
    assert.ok(!markup.includes('reasoning-content'));
    assert.equal(markup.includes('保留完整摘要'), live);
    assert.ok(!/<details[^>]*\sopen(?:=|\s|>)/.test(markup));
    assert.equal(markup.includes('生成中…'), live);
  }
});

test('实时预览使用两行可滚动纯文本，保留全文不挂Markdown、不逐token播报', () => {
  const text = '**未解析标题**\n<script>window.bad=true</script>\n![远程](https://example.invalid/a.png)\n[链接](javascript:alert(1))\n' + '尾部完整字符'.repeat(600);
  const markup = renderToStaticMarkup(<ReasoningDetails text={text} live />);
  assert.match(markup, /reasoning-latest-text reasoning-preview/);
  assert.ok(markup.includes('**未解析标题**'));
  assert.ok(markup.includes('尾部完整字符'.repeat(600)), '裁两行只能影响显示，不可substring截断原文');
  assert.match(markup, /&lt;script&gt;window.bad=true&lt;\/script&gt;/);
  assert.doesNotMatch(markup, /<strong>|<script|<img|<a\b|reasoning-markdown|reasoning-content|aria-live|role="status"/);
  const css = readFileSync(new URL('../components/reasoning-markdown.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /-webkit-line-clamp:/);
  assert.match(css, /max-height:\s*3.3em/);
  assert.match(css, /white-space:\s*pre-wrap/);
  const settled = renderToStaticMarkup(<ReasoningDetails text={text} live updating={false} />);
  assert.match(settled, /已更新/);
  assert.doesNotMatch(settled, /生成中…|aria-live|reasoning-preview/);
  assert.equal(renderToStaticMarkup(<ReasoningDetails text="<think>  </think>" live />), '');
});

test('完整摘要懒挂载后才有复制按钮，复制仅用当前保留文本而非Markdown投影', async () => {
  const copied: string[] = [];
  const exports: { ReasoningDetails?: (props: { text: string; live: boolean; disclosureKey: string }) => React.ReactElement } = {};
  let open = false;
  let markdownMounts = 0;
  let updateLayout: () => void = () => {};
  const original = '**完整摘要**\n\n' + '保留正文 '.repeat(200);
  const code = ts.transpileModule(readFileSync(new URL('../components/ReasoningMarkdown.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, {
    exports,
    require: (name: string) => {
      if (name === 'react') return { memo: (component: unknown) => component, useEffect() {}, useLayoutEffect(effect: () => void) { updateLayout = effect; },
        useState: () => ['', () => undefined], useRef: (value: unknown) => ({ current: value }) };
      if (name === 'react/jsx-runtime') return jsxRuntime;
      if (name.includes('thinkingContent')) return { thinkingDisplayText: (value: string) => value.trim() };
      if (name.includes('useExecutionDisclosure')) return { useExecutionDisclosure: (_initial: boolean, lifecycle: string, identity: string) => {
        assert.equal(lifecycle, 'live'); assert.equal(identity, 'window:session:turn:thinking'); return [open, () => undefined];
      } };
      if (name.includes('copyText')) return { copyText: async (value: string) => { copied.push(value); } };
      if (name.includes('ModelMarkdown')) return { ModelMarkdown: () => { markdownMounts++; return null; } };
      if (name.includes('ReasoningLanguageSettings')) return { useReasoningLanguage: () => 'original' };
      if (name.includes('localReasoningTranslation')) return { translateReasoningLocally: async () => undefined };
      if (name.includes('CollapsibleDetails')) return { CollapsibleDetails: ({ children }: { children: React.ReactNode }) => <div>{children}</div> };
      if (name.includes('Icons')) return { I: () => null };
      if (name.endsWith('.css')) return {};
      assert.fail(`未预期依赖 ${name}`);
    },
  });
  const closed = exports.ReasoningDetails!({ text: original, live: true, disclosureKey: 'window:session:turn:thinking' });
  const preview = React.Children.toArray((closed.props as { children: React.ReactNode }).children)
    .find(child => React.isValidElement<{className: string}>(child) && child.props.className?.includes('reasoning-preview'));
  assert.ok(React.isValidElement<{ref: {current: {scrollHeight: number; scrollTop: number}}}>(preview));
  const viewport = preview.props.ref.current = { scrollHeight: 400, scrollTop: 0 };
  updateLayout();
  assert.equal(viewport.scrollTop, 400, '实时预览第一次显示就应跟随段尾');
  viewport.scrollHeight = 600;
  updateLayout();
  assert.equal(viewport.scrollTop, 600, '有新的文字换行后应继续跟随段尾');
  renderToStaticMarkup(closed);
  assert.equal(markdownMounts, 0);
  assert.doesNotMatch(renderToStaticMarkup(closed), /复制思考摘要/);
  open = true;
  const expanded = exports.ReasoningDetails!({ text: original, live: true, disclosureKey: 'window:session:turn:thinking' });
  const buttons: Array<React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }>> = [];
  const visit = (node: React.ReactNode) => {
    React.Children.forEach(node, child => {
      if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(child)) return;
      if (child.type === 'button') buttons.push(child);
      visit(child.props.children);
    });
  };
  visit(expanded);
  const copy = buttons.find(button => button.props.children === '复制思考摘要');
  assert.ok(copy);
  copy.props.onClick!();
  await Promise.resolve();
  assert.deepEqual(copied, [original]);
  renderToStaticMarkup(expanded);
  assert.equal(markdownMounts, 1, '只在用户展开后挂载完整Markdown');
});
