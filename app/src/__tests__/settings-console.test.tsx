import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { usageDashboardData, usageActivity, usageModelPath, DASHBOARD_MODEL_LIMIT } from '../api/usageDashboard';
import { usageOverviewData } from '../api/usageOverview';
import type { UsageEntry, UsageLedger } from '../api/usageLedger';
import { projectOverview, filterProjectOverview } from '../api/projectOverview';
import { UsageDashboard } from '../components/UsageDashboard';
import { ProjectsSettings } from '../components/ProjectsSettings';
import { Settings } from '../ideWorkbench/Settings';
Object.assign(globalThis, { React });
const now = new Date(2026, 11, 6, 12).getTime();
const entry = (patch: Partial<UsageEntry> = {}): UsageEntry => ({ day: '2026-12-06', providerId: 'provider-a', model: 'model-a', purpose: 'development',
  requests: 1, failures: 0, cancelledRequests: 0, inputTokens: 80, outputTokens: 20, cost: .3,
  unpricedRequests: 0, estimatedRequests: 0, sessionIds: ['must-remain-private'], ...patch });
const ledger = (entries: UsageEntry[]): UsageLedger => ({ entries, expiredRequests: 10, omittedRequests: 3 });

test('用量控制台逐日模型与原台账一致，同名模型按供应商区分且不泄露会话', () => {
  const original = ledger([entry(), entry({ day: '2026-12-05', purpose: 'review', inputTokens: 40 }), entry({ providerId: 'provider-b' }), entry({ day: '2026-12-07' }), entry({ day: '2026-10-01' })]);
  const before = JSON.stringify(original), result = usageDashboardData(original, 7, now);
  assert.equal(result.today.total.requests, 2); assert.equal(result.today.models, 2);
  assert.equal(result.total.requests, 3); assert.equal(result.tokens.reduce((sum, value) => sum + value, 0), 260);
  assert.equal(result.models.length, 2);
  for (let index = 0; index < 7; index++) { assert.equal(result.models.reduce((sum, model) => sum + model.points[index], 0), result.tokens[index]); }
  assert.equal(result.expiredRequests, 10); assert.equal(result.omittedRequests, 3);
  assert.doesNotMatch(JSON.stringify(result), /must-remain-private|sessionIds|budgetReceipts/);
  assert.equal(JSON.stringify(original), before);
});

test('模型排行最多六项，其他模型合并仍保存逐日与总量且安全投影有界', () => {
  const result = usageDashboardData(ledger(Array.from({ length: 4096 }, (_, index) => entry({ providerId: 'p'.repeat(240) + index,
    model: 'm'.repeat(240) + index, inputTokens: index, outputTokens: 0 }))), 60, now);
  assert.equal(result.models.length, DASHBOARD_MODEL_LIMIT + 1);
  assert.equal(result.models.at(-1)?.name, '其他模型');
  assert.equal(result.models.reduce((sum, model) => sum + model.tokens, 0), result.total.inputTokens);
  assert.equal(result.models.reduce((sum, model) => sum + model.points.at(-1)!, 0), result.total.inputTokens);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 32 * 1024);
  const full = usageOverviewData(ledger(Array.from({ length: 4096 }, (_, index) => entry({ providerId: 'p'.repeat(240) + index }))), 60, now);
  assert.ok(Buffer.byteLength(JSON.stringify(full)) < 512 * 1024);
});

test('每日、按周和累计真实聚合，跨周/年及空窗口均准确', () => {
  const value = { dates: ['2026-12-06','2026-12-07','2026-12-08'], tokens: [10, 20, 30] };
  assert.deepEqual(usageActivity(value, 'daily').map(cell => cell.tokens), [10,20,30]);
  assert.deepEqual(usageActivity(value, 'weekly'), [{ from: '2026-12-06', to: '2026-12-06', tokens: 10 }, { from: '2026-12-07', to: '2026-12-08', tokens: 50 }]);
  assert.deepEqual(usageActivity(value, 'cumulative').map(cell => cell.tokens), [10,30,60]);
  assert.deepEqual(usageActivity({ dates: [], tokens: [] }, 'daily'), []);
  assert.deepEqual(usageActivity({ dates: ['2026-12-31','2027-01-01'], tokens: [1,2] }, 'weekly')[0], { from:'2026-12-31',to:'2027-01-01',tokens:3 });
  assert.equal(usageDashboardData(ledger([]), 1, now).dates[0], '2026-12-06');
  for (const days of [0,61,NaN,1.5]) { assert.throws(() => usageDashboardData(ledger([]), days, now), /统计天数/); }
  assert.throws(() => usageDashboardData(ledger([]), 7, NaN), /日期/);
  assert.throws(() => usageDashboardData(ledger([entry({ inputTokens: Number.MAX_SAFE_INTEGER }),entry()]), 7, now), /安全范围/);
});

test('趋势路径有零基线、单点和空数据兜底，未知费用仍明确待计价', () => {
  assert.equal(usageModelPath([], 1), ''); assert.match(usageModelPath([10], 0), /^M378,/);
  assert.match(usageModelPath([0,10], 10), / C/); assert.match(usageModelPath([0,10],10,true), /204 Z$/);
  const html = renderToStaticMarkup(<UsageDashboard data={usageDashboardData(ledger([entry({ cost: 0, unpricedRequests: 1 })]), 7, now)} />);
  assert.match(html, /待计价/); assert.match(html, /usage-metrics-four/); assert.match(html, /模型用量分布/);
  assert.match(html, /linearGradient/); assert.match(html, /stroke-dasharray/); assert.match(html, /查看趋势数据/);
  assert.doesNotMatch(html, /NaN|Infinity|must-remain-private/);
  const empty = renderToStaticMarkup(<UsageDashboard data={usageDashboardData(ledger([]), 7, now)} />);
  assert.match(empty, /暂无已记录请求/); assert.match(empty, /暂无已记录 Token/);
});

test('项目只统计未归档项目会话，路径去重、日期缺失及最近目录保持真实', () => {
  const rows = projectOverview([
    { id:'p1',workspaceKind:'project',workspacePath:'D:/Demo',updatedAt:'2026-12-05T01:00:00Z' },
    { id:'p2',workspaceKind:'project',workspacePath:'d:\\demo\\',updatedAt:'2026-12-06T01:00:00Z' },
    { id:'p2',workspaceKind:'project',workspacePath:'D:/Demo' },
    { id:'normal',workspaceKind:'default',workspacePath:'D:/Demo' },
    { id:'archived',workspaceKind:'project',workspacePath:'D:/Demo',archivedAt:'2026-12-06' },
    { id:'empty',workspaceKind:'project',workspacePath:'' },
    { id:'missing-date',workspaceKind:'project',workspacePath:'/Code/Other',updatedAt:'bad' },
  ],['D:/Demo','D:/Recent','']);
  assert.equal(rows.length,3); const demo=rows.find(row=>row.name==='Demo')!;
  assert.equal(demo.sessions,2);assert.equal(demo.latestSessionId,'p2');assert.equal(demo.recent,true);
  assert.equal(rows.find(row=>row.name==='Other')?.updatedAt,undefined);
  assert.equal(filterProjectOverview(rows,'DEMO','all','activity').length,1);
  assert.equal(filterProjectOverview(rows,'','sessions','sessions').length,2);
  assert.equal(filterProjectOverview(rows,'','recent','name').length,2);
  assert.equal(filterProjectOverview(rows,'','all','sessions')[0].sessions,2);
  assert.equal(filterProjectOverview(rows,'','all','activity')[0].name,'Demo');
  assert.deepEqual(projectOverview([]),[]);
  const html=renderToStaticMarkup(<ProjectsSettings rows={rows} onOpenSession={()=>assert.fail('只渲染不打开')} />);
  assert.match(html,/<table/);assert.match(html,/<thead/);assert.match(html,/<colgroup/);assert.match(html,/此电脑/);assert.match(html,/暂无记录/);assert.match(html,/复制路径/);
  assert.doesNotMatch(html,/normal|archived|aria-label="删除项目/);
  assert.match(renderToStaticMarkup(<ProjectsSettings rows={[]} />),/暂无项目/);
});

test('插件设置包含真实新增入口、分组和搜索，初始表单均折叠', () => {
  const html=renderToStaticMarkup(<Settings initial={{executable:'',nodeExecutable:'',proxy:'',noProxy:'',theme:'dark',language:'zh-CN',fontSize:14,accent:'#3b82f6',maxMinutes:30,permissionMode:'confirm-changes'}} onConfiguration={()=>assert.fail('只渲染不修改')} onClose={()=>assert.fail('只渲染不关闭')} />);
  for(const label of ['常规','外观','项目管理','帮助与诊断','数据与统计','搜索设置']) {assert.ok(html.includes(label),label);}
  assert.doesNotMatch(html,/aria-expanded="true"/);
});
