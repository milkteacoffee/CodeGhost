import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
Object.assign(globalThis, { React });
const { SegmentedControl } = await import('../components/SegmentedControl');
const { SettingsDisclosure } = await import('../components/SettingsDisclosure');
const { ProviderBrandIcon } = await import('../components/ProviderBrandIcon');
const { UsageSummaryMetrics } = await import('../components/UsageSummaryMetrics');
const { UsageActivityTrend } = await import('../components/UsageActivityTrend');
const { SessionNavigationGroup } = await import('../components/SessionNavigationGroup');
const { skillCatalogVisual } = await import('../api/skillCatalogPresentation');

test('官方渠道各自使用本机品牌 SVG，自定义网关不冒用官方品牌', () => {
  for (const providerId of ['openai', 'anthropic', 'gemini', 'deepseek', 'kimi', 'qwen', 'zhipu', 'doubao', 'minimax', 'baidu', 'hunyuan', 'spark', 'yi', 'baichuan', 'custom']) {
    const html = renderToStaticMarkup(<ProviderBrandIcon providerId={providerId} />);
    assert.match(html, /width:16px;height:16px/);
    assert.match(html, new RegExp(`data-provider-brand="${providerId}"`));
    assert.doesNotMatch(html, /src="https?:|<img/);
    if (providerId === 'custom') assert.match(html, /lucide-server/);
    else { assert.match(html, /width="16"/); assert.match(html, /height="16"/); }
  }
});

test('默认折叠不丢弃内容，头部动作与触发器并列；支持受控和默认展开', () => {
  const render = (props = {}) => renderToStaticMarkup(<SettingsDisclosure label="设置" actions={<button>检查</button>} {...props}><input defaultValue="保留草稿" /></SettingsDisclosure>);
  const closed = render();
  assert.match(closed, /aria-expanded="false"/); assert.match(closed, /hidden=""[^>]*class="settings-disclosure-body"/);
  assert.match(closed, /value="保留草稿"/); assert.ok(closed.indexOf('检查') > closed.indexOf('</h3>'));
  for (const props of [{ open: true }, { defaultOpen: true }]) {
    assert.match(render(props), /aria-expanded="true"/); assert.doesNotMatch(render(props), /hidden=""/);
  }
});

test('胶囊选择只暴露一个键盘起点，并可统一禁用', () => {
  const html = renderToStaticMarkup(<SegmentedControl label="类型" value="a" onChange={() => assert.fail('渲染不保存')}
    options={[{ value: 'a', label: '官方' }, { value: 'b', label: '本地' }]} disabled />);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
  assert.match(html, /aria-pressed="true"/); assert.doesNotMatch(html, /<select/);
});

test('普通和项目列表标题保留语义锚点，数量简洁且路径由统一提示呈现', () => {
  const ordinary = renderToStaticMarkup(<SessionNavigationGroup title="普通对话" count={1}>会话</SessionNavigationGroup>);
  const project = renderToStaticMarkup(<SessionNavigationGroup title="工程" path="D:/fixture" count={3}>会话</SessionNavigationGroup>);
  assert.match(ordinary, /lucide-message-square/); assert.doesNotMatch(ordinary, /个会话/);
  assert.match(project, /lucide-folder/); assert.match(project, /session-project-icon/); assert.match(project, /3 个会话/);
});

test('技能按语义分配图标，未知类型仍有克制的兜底', () => {
  for (const [name, icon] of [['Git 提交', 'i-branch'], ['代码审查', 'i-search'], ['运行测试', 'i-check'], ['终端命令', 'i-terminal'], ['浏览器', 'i-globe'], ['PDF', 'i-doc'], ['其他', 'i-blocks']]) {
    assert.equal(skillCatalogVisual({ kind: 'builtin', name, description: '' }).icon, icon);
  }
  assert.equal(skillCatalogVisual({ kind: 'mcp', name: '', description: '' }).tone, 'violet');
});

test('两端摘要保留零值和双币，空趋势与真实逐日数据分开表达', () => {
  const total = { cost: 0, requests: 0, inputTokens: 0, outputTokens: 0, usdCost: 0 };
  const zero = renderToStaticMarkup(<UsageSummaryMetrics total={total} />);
  assert.match(zero, /¥0.0000/); assert.match(zero, /USD 0.0000/);
  const large = renderToStaticMarkup(<UsageSummaryMetrics total={{ ...total, cost: 100000, usdCost: 100000 }} />);
  assert.match(large, /¥100K/);
  assert.match(renderToStaticMarkup(<UsageActivityTrend rows={[]} />), /暂无已记录请求/);
  const chart = renderToStaticMarkup(<UsageActivityTrend rows={[{ key: '2026-12-03', inputTokens: 20, outputTokens: 5 }]} />);
  assert.match(chart, /25 Tokens/); assert.doesNotMatch(chart, /NaN|Infinity/);
});
