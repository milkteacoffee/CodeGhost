import assert from 'node:assert/strict';
import './ssr-css-loader';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { appendUsage, parseUsageLedger, USAGE_LEDGER_KEY } from '../api/usageLedger';

const { UsageOverview } = await import('../components/UsageOverview');
const storage = new Map<string, string>();
Object.assign(globalThis, { React });
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null } });
let ledger = parseUsageLedger(null);
for (let index = 0; index < 12; index++) {
  ledger = appendUsage(ledger, { providerId: 'fixture', model: 'model', probe: false, outcome: 'success', durationMs: 1,
    usage: { inputTokens: 1000000, outputTokens: 0, estimated: true } }, 'development', `session-${index}`,
  { inputPerMillion: index + 1, outputPerMillion: 0 });
}
storage.set(USAGE_LEDGER_KEY, JSON.stringify(ledger));
storage.set('codeghost.provider-config.v1', JSON.stringify({ providers: { fixture: { displayName: '我的合成中转站' } } }));
const html = renderToStaticMarkup(<UsageOverview sessions={[{ id: 'session-11' }, { id: 'session-10', archivedAt: '2026-09-22' }]} onOpenSession={() => {}} />);
assert.equal((html.match(/role="combobox"/g) ?? []).length, 5, '统计范围、供应商、模型类型、具体模型和用量分组均使用真实的 BoundedSelect');
for (const [label, value] of [['统计范围', '近 7 天'], ['用量供应商筛选', '全部供应商'], ['用量模型类型筛选', '全部类型'], ['用量具体模型筛选', '全部模型'], ['用量分组', '用途']]) {
  const control = html.match(new RegExp(`<button\\b[^>]*aria-label="${label}"[^>]*>(.*?)</button>`));
  assert.ok(control, `必须渲染 ${label} 的真实按钮`);
  assert.match(control[0], /role="combobox"/);
  assert.match(control[0], /aria-expanded="false"/);
  assert.ok(control[1].includes(`<span class="bounded-select-value">${value}</span>`), `${label} 必须显示默认选中值`);
}
assert.equal((html.match(/<ol>([\s\S]*?)<\/ol>/)?.[1].match(/<li>/g) ?? []).length, 10);
assert.ok(html.includes('session-11') && !html.includes('>session-0<'));
assert.match(html, /会话已归档，请先在历史中恢复/);
assert.match(html, /该会话不在当前本地会话列表中/);
assert.match(html, /12 次为估算用量/);
assert.match(html, /实际花费可能更高/);
assert.match(html, /<th>花费<\/th>/);
assert.match(html, /aria-expanded="false"[^>]*class="settings-disclosure-trigger"[^>]*>[\s\S]*?<span>花费最高的十个会话<\/span>/);
assert.match(html, /role="group" aria-label="用量总览"/);
assert.match(html, /仅按已计价花费排序/);
assert.match(html, /aria-label="近 7 天每日已计价花费趋势"/);
assert.match(html, /供应商用量趋势/);
assert.match(html, /我的合成中转站/);
assert.match(html, /近 7 天供应商每日Token 用量折线图/);
assert.ok(html.indexOf('aria-label="用量总览"') < html.indexOf('供应商用量趋势'), '按新要求今日摘要位于趋势之前');
assert.match(html, /今日已花费/); assert.match(html, /本地今天/);
assert.ok(html.indexOf('aria-label="用量总览"') < html.indexOf('aria-label="花费上限"'), '紧凑摘要位于预算之前');
assert.match(html, /aria-label="用量统计说明" data-cg-tooltip="true"/);
assert.doesNotMatch(html, /成本/);
const originalGetItem = globalThis.localStorage.getItem;
globalThis.localStorage.getItem = (key: string) => {
  if (key === 'codeghost.provider-config.v1') throw new Error('合成供应商名称读取失败');
  return originalGetItem(key);
};
try {
  const fallback = renderToStaticMarkup(<UsageOverview />);
  assert.match(fallback, /供应商用量趋势/);
  assert.match(fallback, /data-provider-id="fixture"/);
  assert.doesNotMatch(fallback, /用量统计不可用/);
} finally { globalThis.localStorage.getItem = originalGetItem; }
storage.set(USAGE_LEDGER_KEY, JSON.stringify({ ...ledger, entries: [] }));
assert.match(renderToStaticMarkup(<UsageOverview />), /暂无请求记录/);
const unpriced = { ...ledger, entries: ledger.entries.map(entry => ({ ...entry, cost: 0, unpricedRequests: entry.requests })) };
storage.set(USAGE_LEDGER_KEY, JSON.stringify(unpriced));
assert.match(renderToStaticMarkup(<UsageOverview />), /暂无已计价花费/);
assert.match(renderToStaticMarkup(<UsageOverview />), /未定价，不代表免费/);
storage.set(USAGE_LEDGER_KEY, JSON.stringify({ ...ledger, entries: ledger.entries.map(entry => ({ ...entry, cost: 0, unpricedRequests: 0 })) }));
assert.match(renderToStaticMarkup(<UsageOverview />), /已计价花费为 ¥0/);
storage.set(USAGE_LEDGER_KEY, '{broken');
assert.match(renderToStaticMarkup(<UsageOverview />), /不能将此状态当作零消耗/);
console.log('用量界面：最贵十会话、归档/缺失禁用、估算与未定价提示、损坏账本错误通过');
