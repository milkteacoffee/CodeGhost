import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { measureContextUsage, withReportedContextUsage } from '../api/contextUsage';
const { ContextMeter, contextMeterView } = await import('../components/ContextMeter');

test('用量阈值按80%和95%切换，超限保留数值但圆环封顶', () => {
  for (const [used, level] of [[0, 'normal'], [799, 'normal'], [800, 'warning'], [949, 'warning'], [950, 'critical'], [1500, 'critical']] as const) {
    const view = contextMeterView(used, 1000);
    assert.equal(view.level, level);
    assert.equal(view.percent, Math.min(100, Math.round(used / 10)));
  }
  assert.match(contextMeterView(544310, 1000000).label, /544K \/ 1M/);
  assert.match(contextMeterView(1500, 1000).label, /150%/);
});

test('未知与非法用量不伪造空余空间', () => {
  for (const total of [undefined, -1, NaN, Infinity, 1.5]) {
    const view = contextMeterView(total, 1000);
    assert.equal(view.level, 'unknown'); assert.equal(view.percent, undefined);
    assert.match(view.label, /暂不可用/);
  }
  for (const limit of [0, -1, NaN, Infinity, 1.5]) assert.equal(contextMeterView(100, limit).percent, undefined);
});

test('默认只有小环，数值只供无障碍及悬浮提示；复用报告用量而非累计账单', () => {
  const usage = withReportedContextUsage(measureContextUsage([], []), 544310);
  const html = renderToStaticMarkup(<ContextMeter usage={usage} messages={[]} limit={1000000} />);
  assert.match(html, /role="progressbar"/); assert.match(html, /aria-valuenow="54"/);
  assert.match(html, /544K \/ 1M/); assert.match(html, /data-level="normal"/);
  assert.doesNotMatch(html, /role="tooltip"|role="dialog"|ctx-summary|context-usage/);
  assert.equal(html.replace(/<[^>]*>/g, ''), '');
  const empty = renderToStaticMarkup(<ContextMeter messages={[]} limit={1000000} />);
  assert.match(empty, /data-level="unknown"/); assert.doesNotMatch(empty, /aria-valuenow/);
});

test('运行中计入本轮输出，换窗记忆按现有会话统计恢复', () => {
  const observedAt = Date.now();
  const usage = { ...measureContextUsage([{ role: 'user' as const, content: '本轮输入' }], []), observedAt };
  const html = renderToStaticMarkup(<ContextMeter usage={usage} messages={[]} limit={1000}
    active startedAt={new Date(observedAt - 1).toISOString()} streamText={'最新输出'.repeat(100)} />);
  assert.match(html, /data-level="normal"/); assert.doesNotMatch(html, /aria-valuenow="0"/);
  const remembered = renderToStaticMarkup(<ContextMeter messages={[]} limit={1000}
    memory={{ text: '明确长期约定'.repeat(20), turnAt: 1, updatedAt: new Date(observedAt).toISOString() }} />);
  assert.doesNotMatch(remembered, /data-level="unknown"/);
});
