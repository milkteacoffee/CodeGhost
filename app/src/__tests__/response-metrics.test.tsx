import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyEvents, type Turn } from '../ideWorkbench/protocol';
import { inspectIdeWorkspace } from '../api/ideInspection';
import type { Message, Session } from '../data/types';
Object.assign(globalThis, { React });
const { ResponseMetrics } = await import('../components/ResponseMetrics');
const { responseMetricItems } = await import('../lib/responseMetrics');
const { ideHistoryOutline } = await import('../ideWorkbench/historyOutline');

const metrics: Message = { t: 'text', text: '完整结论', durationMs: 305100,
  usage: { inputTokens: 3095620, outputTokens: 9013 },
  usageByRoute: [{ phase: 'executor', providerId: 'fixture', model: 'local-model', inputTokens: 3095620, outputTokens: 9013 }],
  longDevelopment: { targetMs: 3600000, elapsedMs: 305100, stages: 2, lastDevelopmentMs: 300000 } };

test('紧凑单位与中文时长默认收起，说明执行阶段耗时边界和均速口径', () => {
  const items = responseMetricItems(metrics);
  assert.deepEqual(items.map(item => item.value), ['3.1M', '9.01K', '5 分 5 秒', '29.5 tok/s']);
  assert.equal(items[2].label, '执行阶段耗时');
  assert.match(items[2].detail, /人工审批等待，不含排队、执行前检查和最终界面渲染/);
  assert.equal(items[3].label, '阶段均速');
  assert.match(items[3].detail, /执行阶段耗时.*不能代表模型瞬时/);
  const html = renderToStaticMarkup(<ResponseMetrics message={metrics} />);
  assert.match(html, /用量与耗时/); assert.doesNotMatch(html, /<details[^>]*open/);
  assert.match(html, /local-model/); assert.match(html, /持续开发目标 1 小时/); assert.match(html, /2 个执行阶段/);
});

test('零值、未知、无效值和估算不伪造统计或除零', () => {
  assert.deepEqual(responseMetricItems({}), []);
  assert.equal(renderToStaticMarkup(<ResponseMetrics message={{}} />), '');
  assert.deepEqual(responseMetricItems({ durationMs: 0, usage: { inputTokens: 0, outputTokens: 0 } }).map(item => item.value), ['0', '0', '0 毫秒']);
  assert.deepEqual(responseMetricItems({ durationMs: Infinity, usage: { inputTokens: -1, outputTokens: NaN } }).map(item => item.value), ['—', '—']);
  assert.deepEqual(responseMetricItems({ durationMs: 1000, usage: { outputTokens: 20, estimated: true } }).map(item => item.value), ['—', '≈20', '1 秒', '≈20.0 tok/s']);
  assert.match(responseMetricItems({ usage: { inputTokens: 0, estimated: true } })[0].detail, /含本地估算/);
  assert.equal(responseMetricItems({ durationMs: 86400000 })[2].value, '1 天');
});

test('PC历史经过本地投影、插件协议后与PC渲染完全一致', async () => {
  const workspace = 'D:/fixture/metrics';
  const session = { id: 'fixture', title: '合成统计', workspacePath: workspace, status: 'done', messages: [{ t: 'user', text: '要求' }, metrics] } as Session;
  const data = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'fixture' },
    { read: async () => JSON.stringify({ work: [session] }), configuredModels: () => [] });
  assert.ok('messages' in data); if (!('messages' in data)) return;
  const turn = applyEvents([], [{ type: 'history', data: JSON.parse(JSON.stringify(data)) }])[0];
  assert.deepEqual(turn.usageByRoute, metrics.usageByRoute); assert.deepEqual(turn.longDevelopment, metrics.longDevelopment);
  assert.equal(renderToStaticMarkup(<ResponseMetrics message={turn} />), renderToStaticMarkup(<ResponseMetrics message={metrics} />));
  const live = applyEvents([], [{ type: 'turn', text: '要求' }, { type: 'usage', usage: metrics.usage },
    { type: 'result', text: metrics.text, durationMs: metrics.durationMs, usageByRoute: metrics.usageByRoute, longDevelopment: metrics.longDevelopment }])[0];
  assert.equal(renderToStaticMarkup(<ResponseMetrics message={live} />), renderToStaticMarkup(<ResponseMetrics message={metrics} />));
  const tail = applyEvents([], [{ type: 'history', data: {
    ...JSON.parse(JSON.stringify(data)), messages: JSON.parse(JSON.stringify(data.messages.slice(1))),
  } }]);
  const joined = applyEvents(tail, [{ type: 'history', prepend: true, data: { ...data, messages: data.messages.slice(0, 1) } }])[0];
  assert.equal(renderToStaticMarkup(<ResponseMetrics message={joined} />), renderToStaticMarkup(<ResponseMetrics message={metrics} />));
});

test('导航复用PC任务标题和状态；附件、未回复、运行和失败分别标记', () => {
  const blank = { reply: '', thinking: '', tools: [], attachments: [] };
  const turns: Turn[] = [{ ...blank, id: 0, text: '  第一轮\n要求  ', reply: '结论' },
    { ...blank, id: 1, text: '', attachments: [{ name: 'image.png', kind: 'image', size: 1 }] },
    { ...blank, id: 2, text: '失败', phase: 'error' }];
  assert.deepEqual(ideHistoryOutline(turns, false).map(item => [item.title, item.state]), [['第一轮 要求', 'replied'], ['附件：image.png', 'unanswered'], ['失败', 'attention']]);
  assert.equal(ideHistoryOutline(turns, true).at(-1)?.state, 'running');
  assert.deepEqual(ideHistoryOutline([{ ...blank, id: 0, text: '' }], false), []);
  assert.equal(ideHistoryOutline([{ ...blank, id: 0, text: '很'.repeat(150) }], false)[0].title.length, 100);
});
