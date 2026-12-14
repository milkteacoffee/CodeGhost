import './ssr-css-loader';
import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { usageOverviewData } from '../api/usageOverview';
import { parseUsageLedger, type UsageEntry, type UsageLedger } from '../api/usageLedger';
import { endpointStatsDay } from '../api/providerStats';
import { buildProviderUsageTrend } from '../api/usageProviderTrend';
import { summarizeUsage } from '../api/usageSummary';
import { SettingsPageHeading, SettingsContent } from '../components/ui/SettingsLayout';
import { NavigationItem } from '../components/ui/NavigationItem';
import { WorkspaceNavigation } from '../components/WorkspaceNavigation';
import { UsageSummaryMetrics } from '../components/UsageSummaryMetrics';
import { Button } from '../components/ui/Button';
import { SettingRow } from '../components/SettingRow';
import { applyWorkbenchTheme } from '../ideWorkbench/WorkbenchTheme';
import { colorContrast } from '../api/appearance';
import type { Snapshot } from '../ideWorkbench/protocol';
Object.assign(globalThis, { React });

const now = new Date(2026, 11, 4, 0, 5).getTime();
const today = endpointStatsDay(now);
const dayAt = (offset: number) => endpointStatsDay(new Date(2026, 11, 4 + offset, 12).getTime());
const row = (patch: Partial<UsageEntry> = {}): UsageEntry => ({ day: today, providerId: 'fixture', model: 'private-model',
  purpose: 'development', sessionIds: ['private-session'], requests: 2, failures: 0, cancelledRequests: 0,
  inputTokens: 100, outputTokens: 20, cost: 1, unpricedRequests: 0, estimatedRequests: 0, ...patch });
const ledger = (entries: UsageEntry[]): UsageLedger => ({ entries, expiredRequests: 3, omittedRequests: 4 });

test('本地今天排除昨日、未来和过期记录，趋势保留选择范围，零时不按UTC误切日', () => {
  const result = usageOverviewData(ledger([row(), row({ day: dayAt(-1), cost: 10 }), row({ day: dayAt(1), cost: 100 }), row({ day: dayAt(-8), cost: 1000 })]), 7, now);
  assert.ok(result.trendLedger);
  assert.equal(result.today.day, today); assert.equal(result.today.total.cost, 1);
  assert.equal(result.today.total.requests, 2); assert.equal(result.today.total.inputTokens, 100);
  assert.equal(result.summary.total.cost, 11); assert.equal(result.trendLedger.entries.length, 2);
  assert.deepEqual(result.trendLedger.entries.map(item => item.day).sort(), [dayAt(-1), today].sort());
  assert.equal(result.trendLedger.expiredRequests, 3); assert.equal(result.trendLedger.omittedRequests, 4);
});

test('供应商逐日投影与原台账各项趋势完全相同，不传会话、模型或预算元数据', () => {
  const original = ledger([row(), row({ model: 'another', purpose: 'review', cost: 2, usdCost: 3, estimatedRequests: 1 }),
    row({ providerId: 'second', model: 'third', cost: 0, unpricedRequests: 2, day: dayAt(-1) })]);
  const result = usageOverviewData(original, 7, now);
  assert.ok(result.trendLedger);
  assert.equal(result.trendLedger.entries.length, 2);
  assert.doesNotMatch(JSON.stringify(result.trendLedger), /private-session|private-model|another|third|budgetReceipts/);
  const normalized = parseUsageLedger(JSON.stringify(result.trendLedger));
  for (const metric of ['tokens', 'requests', 'cost'] as const) {
    assert.deepEqual(buildProviderUsageTrend(normalized, metric, 7, undefined, now), buildProviderUsageTrend(original, metric, 7, undefined, now));
  }
  assert.equal(result.today.total.usdCost, 3); assert.equal(result.today.total.estimatedRequests, 1);
});

test('没有今日记录显示真实零，未定价与双币保留口径；旧版不标今日', () => {
  const todayEmpty = usageOverviewData(ledger([row({ day: dayAt(-1) })]), 7, now).today;
  assert.equal(todayEmpty.total.requests, 0);
  const empty = renderToStaticMarkup(<UsageSummaryMetrics total={todayEmpty.total} day={todayEmpty.day} />);
  assert.match(empty, /今日已花费/); assert.match(empty, /¥0.0000/); assert.match(empty, /2026-12-04/);
  const unknown = renderToStaticMarkup(<UsageSummaryMetrics total={{ ...todayEmpty.total, requests: 3, unpricedRequests: 3, usdCost: 1, estimatedRequests: 2 }} day={today} />);
  assert.match(unknown, /待计价/); assert.match(unknown, /3 次未定价/); assert.match(unknown, /USD 1.0000/); assert.match(unknown, /2 次用量估算/);
  const old = renderToStaticMarkup(<UsageSummaryMetrics total={{ ...todayEmpty.total, cost: 0.0000001 }} />);
  assert.doesNotMatch(old, /今日已花费|本地今天/); assert.match(old, /&lt; ¥0.0001/);
});

test('无效范围、无效日期与溢出继续拒绝，聚合不改变原台账', () => {
  const original = ledger([row()]), frozen = structuredClone(original);
  for (const days of [0, 61, 1.5, NaN]) assert.throws(() => usageOverviewData(original, days, now), /统计天数/);
  assert.throws(() => usageOverviewData(original, 7, NaN), /日期|Invalid time/);
  assert.throws(() => usageOverviewData(ledger([row({ inputTokens: Number.MAX_SAFE_INTEGER }), row()]), 7, now), /超出安全范围/);
  usageOverviewData(original, 7, now); assert.deepEqual(original, frozen);
  assert.deepEqual(usageOverviewData(original, 7, now).summary.total, summarizeUsage(original, 'day', 7, now).total);
});

test('4096个长供应商身份不突破宿主帧；明确降为真实每日总量，不截断金额', () => {
  const entries=Array.from({length:4096},(_,index)=>row({providerId:'p'.repeat(240)+index,cost:1}));
  const result=usageOverviewData(ledger(entries),60,now);
  assert.equal(result.trendLimited,true);assert.equal(result.trendLedger,undefined);
  assert.equal(result.summary.total.cost,4096);assert.equal(result.today.total.requests,8192);
  assert.ok(JSON.stringify(result).length<512*1024);
});

test('页面组件统一标题、说明、内容和按钮；导航主操作与自动化使用相同组件', () => {
  const html = renderToStaticMarkup(<section className="cg-settings-system"><SettingsPageHeading id="title" title="常规" description="管理偏好" actions={<Button>刷新</Button>} />
    <SettingsContent role="tabpanel"><SettingRow title="偏好"><Button variant="primary" disabled>保存</Button></SettingRow></SettingsContent></section>);
  assert.match(html, /<h1 id="title">常规/); assert.match(html, /<p>管理偏好/);
  assert.match(html, /cg-settings-content/); assert.match(html, /cg-setting-row/);
  assert.match(html, /cg-button--primary/); assert.match(html, /disabled=""/);
  const nav = renderToStaticMarkup(<WorkspaceNavigation value="tasks" onChange={() => assert.fail('渲染不执行')}>
    <NavigationItem icon={<svg />} emphasized>新建对话</NavigationItem></WorkspaceNavigation>);
  assert.equal((nav.match(/class="cg-navigation-item/g) ?? []).length, 2);
  assert.match(nav, /aria-pressed="true"/); assert.doesNotMatch(nav, /Agent 技能/);
});

test('插件主按钮随宿主与自定义强调色选择可读文字，主题切换不留下旧色', () => {
  const values = new Map<string, string>();
  const root = { dataset: {}, style: { fontSize: '', setProperty: (key: string, value: string) => values.set(key, value), removeProperty: (key: string) => values.delete(key) } };
  const app = { dataset: {} };
  for (const accent of ['#54a8ef', '#000000', '#ffffff', '#a78bfa', '#00ff00', 'invalid']) {
    const snapshot = { settings: { theme: 'dark', fontSize: 14, accent }, ideDark: true } as Snapshot;
    applyWorkbenchTheme(snapshot, root as unknown as HTMLElement, app as HTMLElement);
    assert.ok(colorContrast(values.get('--accent-solid')!, values.get('--accent-on')!) >= 4.5);
  }
  applyWorkbenchTheme({ settings: { theme: 'ide', fontSize: 14, accent: '#000000' }, ideDark: false,
    themeColors: { accent: '#3467bd' } } as Snapshot, root as unknown as HTMLElement, app as HTMLElement);
  assert.equal(values.get('--accent-solid'), '#3467bd');
});
