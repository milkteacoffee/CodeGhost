import assert from 'node:assert/strict';
import { test } from 'node:test';
import './ssr-css-loader';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAgentSettings } from '../api/agentSettings';
const { HelpDetails } = await import('../components/HelpDetails');
const { SettingsDisclosure } = await import('../components/SettingsDisclosure');
const { FileReadCacheSettings } = await import('../components/FileReadCacheSettings');
const { SearchSettings } = await import('../components/SearchSettings');
const { LocalComponentReport } = await import('../components/LocalComponentSettings');
const { ModelPricingSettings } = await import('../components/ModelPricingSettings');
Object.assign(globalThis, { React });

test('说明默认收起，Radix按钮可键盘访问，正文转义保留', () => {
  const html = renderToStaticMarkup(createElement(HelpDetails, { label: '检测说明', children: '<script>不是可执行内容</script>' }));
  assert.match(html, /class="settings-disclosure help-details /);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<button[^>]*aria-controls=/);
  assert.match(html, /<svg[^>]*class="lucide lucide-info ic"[^>]*aria-hidden="true"/);
  assert.match(html, /settings-disclosure-arrow/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(renderToStaticMarkup(createElement(HelpDetails, { children: '帮助' })), /使用说明/);
});

test('缓存四项控制和摘要保留，完整统计及限制只在详情内', () => {
  const html = renderToStaticMarkup(createElement(FileReadCacheSettings, { enabled: true, onChange: () => undefined,
    onDirectoryChange: () => undefined, onExecutionChange: () => undefined, onFreshChange: () => undefined }));
  assert.equal((html.match(/role="switch"/g) || []).length, 4);
  assert.match(html, /aria-label="缓存运行统计"/);
  assert.match(html, /settings-compact-metrics/);
  assert.match(html, /缓存统计与适用边界/);
  assert.match(html, /统计范围与隐私/);
  assert.match(html, /字符统计不是 Token、费用或延迟节省/);
  assert.doesNotMatch(html, /<details[^>]* open/);
});

test('联网搜索保留开关、主动检测与显式隐私摘要，不默认为可用', () => {
  const html = renderToStaticMarkup(createElement(SearchSettings, { settings: getAgentSettings(), onChange: () => undefined }));
  assert.match(html, /开启联网搜索/);
  assert.match(html, /官网服务待检测/);
  assert.match(html, /检测官网服务/);
  assert.match(html, /仅向官网发送关键词和结果条数，不上传项目文件或模型密钥/);
  assert.match(html, /搜索隐私与服务说明/);
  assert.match(html, /自建编程资料库仅覆盖已收录内容/);
  assert.match(html, /检测只查询服务状态，不发起搜索/);
  assert.match(html, /旧版服务可能将查询转交外部搜索服务/);
  assert.doesNotMatch(html, /上游|已就绪|官方搜索（默认）/);
  const disabled = renderToStaticMarkup(createElement(SearchSettings, {
    settings: { ...getAgentSettings(), webSearchEnabled: false }, onChange: () => undefined,
  }));
  assert.match(disabled, /已关闭/);
  assert.doesNotMatch(disabled, /已选择|当前使用/);
});

test('模型计价保留可编辑单价及费用警示，公式按需解释', () => {
  const html = renderToStaticMarkup(createElement(ModelPricingSettings, { models: ['gpt-image-1'], defaultModel: 'gpt-image-1', value: {}, onChange: () => undefined, outputType: () => 'image' }));
  assert.match(html, /输入价/);
  assert.match(html, /输出价/);
  assert.match(html, /缺少用量不代表免费/);
  assert.match(html, /价格计算规则/);
  assert.match(html, /实际以供应商账单为准/);
  assert.doesNotMatch(html, /<details[^>]* open/);
});

test('本机组件名称和状态始终保留，技术命令折叠且警告不隐藏', () => {
  const html = renderToStaticMarkup(createElement(LocalComponentReport, { state: { status: 'ready', report: {
    workspacePath: 'D:/fixture', checkedDirectories: 1, omittedDirectories: 0, warnings: ['组件检测警告必须保留'],
    components: [{ id: 'node', name: 'Node.js', kind: 'runtime', command: 'C:/Program Files/node.exe', args: [], extensions: [], source: 'bundled' }],
  } } }));
  assert.ok(html.includes('<strong>Node.js</strong>'));
  assert.ok(html.includes('local-component-list'));
  assert.ok(html.includes('<code>C:/Program Files/node.exe</code>'));
  assert.match(html, /组件检测警告必须保留/);
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(renderToStaticMarkup(createElement(LocalComponentReport, { state: { status: 'error', error: '未确认' } })), /role="alert"/);
});


test('设置分区默认收起且保留状态，新增配置可展开，不执行或改写配置', () => {
  const closed = renderToStaticMarkup(createElement(SettingsDisclosure, { label: '组件清单', summary: '2 项', icon: 'i-toolbox', children: '详情' }));
  assert.match(closed, /组件清单/);
  assert.match(closed, /2 项/);
  assert.doesNotMatch(closed, /<details[^>]* open/);
  const expanded = renderToStaticMarkup(createElement(SettingsDisclosure, { label: '新增配置', defaultOpen: true, children: '可编辑内容' }));
  assert.match(expanded, /aria-expanded="true"/);
  assert.doesNotMatch(expanded, /hidden=""/);
  assert.match(expanded, /可编辑内容/);
});

test('代码智能收起组件清单但检测告警留在折叠区外，关闭状态明确显示', () => {
  const html = renderToStaticMarkup(createElement(LocalComponentReport, { collapsed: true, state: { status: 'ready', report: {
    workspacePath: 'D:/fixture', checkedDirectories: 1, omittedDirectories: 0, warnings: ['不可隐藏的检测告警'], components: [],
  } } }));
  assert.match(html, /组件清单/);
  assert.ok(html.lastIndexOf('不可隐藏的检测告警') > html.lastIndexOf('help-details-content'));
  assert.match(html, /class="language-support-warning" role="status"/);
  assert.match(renderToStaticMarkup(createElement(LocalComponentReport, { state: null })), /role="status"/);
  assert.match(renderToStaticMarkup(createElement(LocalComponentReport, { state: { status: 'disabled' } })), /自动识别已关闭/);
});
