import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UsageReservationsPanel } from '../components/UsageReservationsPanel';
import { emptyUsageReservations, USAGE_RESERVATIONS_KEY } from '../api/usageReservationState';
import { appendUsage, parseUsageLedger, USAGE_LEDGER_KEY } from '../api/usageLedger';

const storage = new Map<string, string>();
Object.assign(globalThis, { React, localStorage: { getItem: (key: string) => storage.get(key) ?? null } });

test('共享预约界面披露分页、真实路由、超时待核对和估算边界', () => {
  const state = emptyUsageReservations();
  const now = Date.now();
  for (let index = 0; index < 21; index++) state.requests.push({ id: `request-${index}`, taskId: 'task-fixture',
    day: '2026-10-29', providerId: 'actual-provider', model: 'actual-model', createdAt: now - 700000, updatedAt: now - 700000,
    reserved: 1, cost: 0, status: index === 0 ? 'sent' : 'settled', pricing: { inputPerMillion: 2, outputPerMillion: 6 },
    maxOutputTokens: 4096, audits: [] });
  storage.set(USAGE_RESERVATIONS_KEY, JSON.stringify(state));
  const html = renderToStaticMarkup(<UsageReservationsPanel />);
  assert.match(html, /共 21 条，当前展示 1–20 条/);
  assert.match(html, /未展示记录仍占用额度，导出包含全部记录/);
  assert.ok(html.includes('actual-provider / actual-model'));
  assert.match(html, /已发送超时，费用待核对/);
  assert.match(html, /不会超时自动释放/);
  assert.match(html, /不是供应商账单硬封顶/);
  assert.equal((html.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0].match(/<tr>/g) ?? []).length, 20);
  assert.match(html, /下一页/);
  assert.doesNotMatch(html, /<fieldset/);
});

test('历史未知费用可见且损坏数据失败关闭、不覆盖', () => {
  storage.clear();
  const ledger = appendUsage(parseUsageLedger(null), { providerId: 'fixture', model: 'model', probe: false,
    outcome: 'failure', durationMs: 1 }, 'development');
  storage.set(USAGE_LEDGER_KEY, JSON.stringify(ledger));
  assert.match(renderToStaticMarkup(<UsageReservationsPanel />), /历史未知费用（1 天）/);
  storage.set(USAGE_RESERVATIONS_KEY, '{broken');
  assert.match(renderToStaticMarkup(<UsageReservationsPanel />), /共享预约不可用/);
  assert.equal(storage.get(USAGE_RESERVATIONS_KEY), '{broken');
});
