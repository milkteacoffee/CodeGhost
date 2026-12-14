import '../src/__tests__/ssr-css-loader.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EVENT, PRICING, fullLedger } from './usage-budget-retention-fixture.mjs';

const store = new Map();
Object.assign(globalThis, { React, localStorage: { getItem: key => store.get(key) ?? null } });
const { UsageBudgetSettings } = await import('../src/components/UsageBudgetSettings.tsx');
const { UsageBudgetStatus } = await import('../src/components/UsageBudgetStatus.tsx');
const { USAGE_BUDGET_KEY } = await import('../src/api/usageBudget.ts');
const { appendUsage, USAGE_LEDGER_KEY } = await import('../src/api/usageLedger.ts');
const render = component => renderToStaticMarkup(React.createElement(component));

test('旧历史缺失明确提示，保存入口仍能让用户选择取消日月上限', () => {
  store.set(USAGE_BUDGET_KEY, '{"daily":1,"monthly":2}');
  store.set(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], omittedRequests: 2, expiredRequests: 0 }));
  const settings = render(UsageBudgetSettings);
  assert.match(settings, /历史金额缺失，暂停新请求/);
  assert.match(settings, /已知金额不是完整花费/);
  assert.ok(settings.includes('恢复完整记录，或明确取消日/月上限后保存'));
  assert.doesNotMatch(settings, /disabled=""/);
  const status = render(UsageBudgetStatus);
  assert.match(status, /今天花费上限待核对/);
  assert.match(status, /本月花费上限待核对/);
  assert.doesNotMatch(status, /快到上限/);
});

test('完整淘汰汇总仍显示金额并告警，与明细总览口径明确区分', () => {
  const now = Date.now();
  store.set(USAGE_BUDGET_KEY, '{"daily":2,"monthly":2}');
  store.set(USAGE_LEDGER_KEY, JSON.stringify(appendUsage(fullLedger(now), EVENT, 'review', undefined, PRICING, now)));
  const settings = render(UsageBudgetSettings);
  assert.match(settings, /¥2.2500/);
  assert.match(settings, /已到上限，暂停新请求/);
  assert.match(settings, /用途和会话明细仍可能不完整/);
  assert.doesNotMatch(settings, /旧版淘汰记录没有金额汇总/);
  assert.match(render(UsageBudgetStatus), /今天花费已到上限/);
});

test('不设日月上限不隐式禁用模型，界面仍披露历史缺失', () => {
  store.set(USAGE_BUDGET_KEY, '{}');
  store.set(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], omittedRequests: 2, expiredRequests: 0 }));
  assert.equal(render(UsageBudgetStatus), '');
  assert.match(render(UsageBudgetSettings), /已知金额不是完整花费/);
});
