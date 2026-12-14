import assert from 'node:assert/strict';
import test from 'node:test';
import './ssr-css-loader';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseUsageLedger, type UsageEntry, type UsageLedger } from '../api/usageLedger';
import { summarizeUsage } from '../api/usageSummary';
import { buildProviderUsageTrend, MAX_PROVIDER_TREND_LINES, providerTrendValue, type ProviderTrendMetric } from '../api/usageProviderTrend';

Object.assign(globalThis, { React });
const { UsageProviderTrend, usageTrendMaximum, usageTrendPath, formatProviderTrendValue } = await import('../components/UsageProviderTrend');
const now = new Date(2026, 10, 2, 12).getTime();
const entry = (patch: Partial<UsageEntry> = {}): UsageEntry => ({ day: '2026-11-02', purpose: 'development',
  providerId: 'one', model: 'same-model', requests: 2, failures: 0, cancelledRequests: 0, inputTokens: 100, outputTokens: 20,
  cost: 1, unpricedRequests: 0, estimatedRequests: 0, sessionIds: [], ...patch });
const ledger = (entries: UsageEntry[], patch: Partial<UsageLedger> = {}) => parseUsageLedger(JSON.stringify({ entries,
  expiredRequests: 0, omittedRequests: 0, ...patch }));

test('按日期和供应商聚合所有用途与模型，不把同名模型跨供应商混合', () => {
  const data = ledger([entry(), entry({ model: 'another', purpose: 'review', cost: 2 }),
    entry({ providerId: 'two', inputTokens: 200, day: '2026-11-01' })]);
  const snapshot = JSON.stringify(data);
  const trend = buildProviderUsageTrend(data, 'tokens', 7, undefined, now);
  assert.equal(trend.series.length, 2);
  assert.deepEqual(trend.dates, ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);
  assert.equal(trend.series.find(line => line.providerId === 'one')?.points.at(-1)?.value, 240);
  assert.equal(trend.series.find(line => line.providerId === 'two')?.points.at(-2)?.value, 220);
  assert.equal(trend.series[0].points[0].value, 0);
  assert.equal(JSON.stringify(data), snapshot);
});

test('共享汇总口径：失败、取消和探活计入请求数，Token 不叠加额外缓存计数', () => {
  const data = ledger([entry({ purpose: 'probe', requests: 4, failures: 1, cancelledRequests: 1, cost: 0,
    unpricedRequests: 1, estimatedRequests: 1 })]);
  for (const [metric, expected] of [['requests', 4], ['tokens', 120], ['cost', null]] as const) {
    const trend = buildProviderUsageTrend(data, metric, 7, undefined, now);
    assert.equal(trend.series[0].points.at(-1)?.value, expected);
    assert.deepEqual(trend.series[0].total, summarizeUsage(data, 'provider', 7, now).total);
  }
});

test('未定价日期留空，空白日期补零，部分定价不丢失已知花费', () => {
  const trend = buildProviderUsageTrend(ledger([entry({ cost: 0, unpricedRequests: 2 }),
    entry({ day: '2026-11-01', cost: 0.5, unpricedRequests: 1 })]), 'cost', 7, undefined, now);
  assert.equal(trend.series[0].points.at(-1)?.value, null);
  assert.equal(trend.series[0].points.at(-2)?.value, 0.5);
  assert.equal(trend.series[0].points.at(-2)?.unpricedRequests, 1);
  assert.equal(trend.series[0].points[0].value, 0);
  assert.equal(trend.series[0].total.cost, 0.5);
});

test('30/60天、本地跨月跨年日期与首尾包含规则与概览一致', () => {
  for (const days of [1, 7, 30, 60]) {
    const data = ledger([entry(), entry({ day: '2026-11-03' }), entry({ day: '2026-09-03' }), entry({ day: '2026-09-04' })]);
    const trend = buildProviderUsageTrend(data, 'requests', days, undefined, now);
    assert.equal(trend.dates.length, days);
    assert.equal(trend.series.reduce((total, line) => total + line.total.requests, 0), summarizeUsage(data, 'day', days, now).total.requests);
    assert.equal(trend.series[0].total.requests, days === 60 ? 4 : 2);
  }
  const year = buildProviderUsageTrend(ledger([entry({ day: '2025-12-31' })]), 'requests', 7, undefined, new Date(2026, 0, 2, 0, 1).getTime());
  assert.equal(year.dates[0], '2025-12-27');
  assert.equal(year.series[0].points[4].value, 2);
});

test('本地午夜按日历天补齐，不以24小时回推制造夏令时偏移', () => {
  const stamp = new Date(2026, 2, 10, 0, 5).getTime();
  const trend = buildProviderUsageTrend(ledger([entry({ day: '2026-03-08' })]), 'tokens', 7, undefined, stamp);
  assert.deepEqual(trend.dates, ['2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']);
  assert.equal(trend.series[0].points[4].value, 120);
});

test('供应商超过六家合并其余，按所选指标排序，不丢弃请求或金额', () => {
  const data = ledger(Array.from({ length: 9 }, (_, index) => entry({ providerId: 'provider-' + index,
    inputTokens: index * 100, outputTokens: 0, requests: 10 - index, cost: 9 - index })));
  for (const metric of ['tokens', 'requests', 'cost'] as const) {
    const trend = buildProviderUsageTrend(data, metric, 7, undefined, now);
    assert.equal(trend.series.length, MAX_PROVIDER_TREND_LINES);
    assert.equal(trend.otherCount, 4);
    assert.equal(trend.series.at(-1)?.providerCount, 4);
    assert.equal(trend.series.at(-1)?.providerId, undefined);
    const expected = summarizeUsage(data, 'provider', 7, now).total;
    for (const field of ['requests', 'inputTokens', 'outputTokens', 'cost'] as const) {
      assert.equal(trend.series.reduce((total, line) => total + line.total[field], 0), expected[field]);
    }
    assert.equal(trend.series[0].providerId, metric === 'tokens' ? 'provider-8' : 'provider-0');
  }
  assert.equal(buildProviderUsageTrend(ledger(data.entries.slice(0, 6)), 'tokens', 7, undefined, now).otherCount, 0);
});

test('单独选择合并项中的供应商；已删除或未知供应商照常保留原身份', () => {
  const data = ledger(Array.from({ length: 8 }, (_, index) => entry({ providerId: 'deleted-' + index, inputTokens: index + 1 })));
  const trend = buildProviderUsageTrend(data, 'tokens', 7, 'deleted-0', now);
  assert.equal(trend.series.length, 1);
  assert.equal(trend.series[0].providerId, 'deleted-0');
  assert.equal(trend.otherCount, 0);
  assert.equal(trend.providers.length, 8);
  assert.equal(buildProviderUsageTrend(data, 'tokens', 7, 'missing', now).series.length, 0);
});

test('空账本与历史不完整信息不伪造供应商', () => {
  const data = ledger([], { expiredRequests: 3, omittedRequests: 4 });
  const trend = buildProviderUsageTrend(data, 'cost', 7, undefined, now);
  assert.deepEqual(trend.series, []);
  assert.equal(trend.dates.length, 7);
  assert.equal(trend.expiredRequests, 3);
  assert.equal(trend.omittedRequests, 4);
});

test('无效指标、日期、天数和溢出必须报错，不当作零用量', () => {
  const data = ledger([entry()]);
  for (const days of [0, -1, 61, 1.5, NaN]) assert.throws(() => buildProviderUsageTrend(data, 'tokens', days, undefined, now));
  for (const metric of ['invalid', 'constructor', '__proto__']) assert.throws(() => buildProviderUsageTrend(data, metric as ProviderTrendMetric, 7, undefined, now));
  assert.throws(() => buildProviderUsageTrend(data, 'tokens', 7, undefined, NaN));
  assert.throws(() => providerTrendValue(entry({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 }), 'tokens'), /安全范围/);
  assert.throws(() => buildProviderUsageTrend(ledger([entry({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 })]), 'tokens', 7, undefined, now));
});

test('走势图最大4096桶仍受六条线及60天限制，汇总一致', () => {
  const data = ledger(Array.from({ length: 4096 }, (_, index) => entry({ providerId: 'provider-' + index })));
  const trend = buildProviderUsageTrend(data, 'requests', 60, undefined, now);
  assert.equal(trend.series.length, 6);
  assert.equal(trend.series.reduce((total, line) => total + line.points.length, 0), 360);
  assert.equal(trend.series.reduce((total, line) => total + line.total.requests, 0), 8192);
});

test('折线段遇未定价断开，单日与零值均使用有限坐标', () => {
  assert.equal(usageTrendPath([1, null, 2, 0], 4), 'M66.00,146.50 M463.33,103.00 L662.00,190.00');
  assert.equal(usageTrendPath([null, null], 4), '');
  assert.match(usageTrendPath([0], 4), /^M364.00,190.00$/);
  for (const metric of ['tokens', 'requests', 'cost'] as const) {
    for (const maximum of [0, 1, 125, 45000, Number.MAX_VALUE]) {
      assert.ok(Number.isFinite(usageTrendMaximum(maximum, metric)));
      assert.ok(usageTrendMaximum(maximum, metric) >= maximum);
    }
  }
  assert.equal(usageTrendMaximum(0, 'tokens'), 4);
  assert.equal(usageTrendMaximum(0, 'cost'), 1);
});

test('花费与大数量格式保留口径，极小正花费不显示免费', () => {
  assert.equal(formatProviderTrendValue(null, 'cost'), '未定价');
  assert.equal(formatProviderTrendValue(0, 'cost'), '¥0.0000');
  assert.equal(formatProviderTrendValue(0.000001, 'cost'), '< ¥0.0001');
  assert.equal(formatProviderTrendValue(1.25, 'cost'), '¥1.2500');
  assert.equal(formatProviderTrendValue(1234, 'tokens'), '1,234 Token');
  assert.equal(formatProviderTrendValue(2, 'requests'), '2 次');
  assert.equal(formatProviderTrendValue(12500, 'tokens', true), '1.25万');
  assert.equal(formatProviderTrendValue(250000000, 'tokens', true), '2.5亿');
  assert.equal(formatProviderTrendValue(1, 'cost', true), '¥1');
});

test('组件提供指标切换、键盘图表、精确日期选择和每日数值，不再显示滑块', () => {
  const html = renderToStaticMarkup(<UsageProviderTrend ledger={ledger([entry({ estimatedRequests: 1 })])} days={7} now={now} />);
  assert.match(html, /供应商用量趋势/);
  assert.match(html, /aria-label="趋势供应商"/);
  assert.equal((html.match(/aria-pressed=/g) ?? []).length, 3);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="趋势日期"/);
  assert.match(html, /type="date" min="2026-10-27" max="2026-11-02" value="2026-11-02"/);
  assert.match(html, /aria-label="趋势前一天"/);
  assert.match(html, /aria-label="趋势后一天"/);
  assert.doesNotMatch(html, /type="range"/);
  assert.match(html, /120 Token/);
  assert.match(html, /1 次请求为估算用量/);
  assert.doesNotMatch(html, /NaN|Infinity|undefined/);
});

test('同名供应商用原ID区分，不把未知供应商误显示成默认官方供应商', () => {
  const html = renderToStaticMarkup(<UsageProviderTrend ledger={ledger([entry(), entry({ providerId: 'two' }), entry({ providerId: 'unknown' })])}
    days={7} now={now} providerNames={{ one: '我的供应商', two: '我的供应商' }} />);
  assert.match(html, /我的供应商（one）/);
  assert.match(html, /我的供应商（two）/);
  assert.match(html, /unknown/);
  assert.doesNotMatch(html, /Anthropic/);
});

test('供应商ID与对象原型同名时仍作为普通文本处理', () => {
  const html = renderToStaticMarkup(<UsageProviderTrend ledger={ledger([entry({ providerId: '__proto__' }),
    entry({ providerId: 'constructor' }), entry({ providerId: 'toString' })])} days={7} now={now} />);
  assert.match(html, /__proto__/);
  assert.match(html, /constructor/);
  assert.match(html, /toString/);
  assert.doesNotMatch(html, /function Object/);
});

test('组件无记录为空状态；聚合异常单独报错；单日也能渲染', () => {
  const empty = renderToStaticMarkup(<UsageProviderTrend ledger={ledger([])} days={7} now={now} />);
  assert.match(empty, /该时间段暂无已记录请求/);
  assert.doesNotMatch(empty, /role="img"/);
  assert.match(renderToStaticMarkup(<UsageProviderTrend ledger={ledger([])} days={0} now={now} />), /趋势统计不可用/);
  const single = renderToStaticMarkup(<UsageProviderTrend ledger={ledger([entry()])} days={1} now={now} />);
  assert.match(single, /disabled=""/);
  assert.doesNotMatch(single, /NaN|Infinity/);
});

test('合并项与历史淘汰提示可见，供应商名称按文本转义', () => {
  const data = ledger(Array.from({ length: 8 }, (_, index) => entry({ providerId: 'provider-' + index })), { expiredRequests: 4, omittedRequests: 3 });
  const html = renderToStaticMarkup(<UsageProviderTrend ledger={data} days={7} now={now} providerNames={{ 'provider-0': '<script>fixture</script>' }} />);
  assert.match(html, /其他 3 家供应商/);
  assert.match(html, /其余 3 家合并/);
  assert.match(html, /历史容量淘汰 3 次、过期 4 次/);
  assert.ok(html.includes('&lt;script&gt;fixture&lt;/script&gt;'));
  assert.doesNotMatch(html, /<script>/);
});
