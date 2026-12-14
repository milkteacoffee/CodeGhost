import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

class FixtureStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
const disk = new Map<string, string>();
let failWrite = false, conflicts = 0;
const native = createPersistentKvFixture(async () => null, disk);
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_compare_exchange') {
    if (failWrite) { throw new Error('fixture write failed'); }
    if (conflicts-- > 0) { return { swapped: false, currentValue: disk.get(String(args?.key)) ?? null }; }
  }
  return native(command, args);
};
Object.assign(globalThis, { Storage: FixtureStorage, localStorage: new FixtureStorage(), window: {
  addEventListener() {}, dispatchEvent() { return true; },
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 },
} });
const kv = await import('../api/persistentKv');
const wb = await import('../api/workbenchState');
const { calendarNotices } = await import('../api/workbenchCalendar');
await kv.hydratePersistentKv();
const notice = calendarNotices(new Date(2026, 9, 24), false)[0];

test('工作台默认、年度领取跨窗口去重与重启恢复', async () => {
  assert.deepEqual(wb.parseWorkbench(null), { version: 1, celebrations: true, seen: [], todos: [] });
  const results = await Promise.all([wb.claimCalendarNotice(notice), wb.claimCalendarNotice(notice)]);
  assert.equal(results.filter(result => result.changed).length, 1);
  assert.deepEqual(wb.parseWorkbench(disk.get(wb.WORKBENCH_KEY)!).seen, [notice.id]);
  assert.equal((await wb.claimCalendarNotice(notice)).changed, false);
  assert.ok(wb.workbenchSnapshot());
  await wb.setWorkbenchCelebrations(false);
  assert.equal((await wb.claimCalendarNotice({ ...notice, id: 'programmer-day:2027', year: 2027 })).changed, false);
  await wb.setWorkbenchCelebrations(true);
});

test('手动待办持久化、并发更新、完成清理不丢失未完成项目', async () => {
  await Promise.all([wb.addWorkbenchTodo('写回归用例', new Date(2026, 9, 24)), wb.addWorkbenchTodo('整理发布说明')]);
  let state = wb.parseWorkbench(disk.get(wb.WORKBENCH_KEY)!);
  assert.equal(state.todos.length, 2);
  const done = state.todos[0].id;
  await wb.toggleWorkbenchTodo(done, true);
  await Promise.all([wb.clearCompletedTodos(), wb.addWorkbenchTodo('休息一下')]);
  state = wb.parseWorkbench(disk.get(wb.WORKBENCH_KEY)!);
  assert.equal(state.todos.length, 2);
  assert.ok(state.todos.every(item => !item.done));
  await assert.rejects(() => wb.toggleWorkbenchTodo(done, false), /已被其他窗口删除/);
  for (const value of ['', ' '.repeat(5), 'x'.repeat(161), 'api_key=sk-12345678901234567890123456789012']) {
    assert.throws(() => wb.addWorkbenchTodo(value));
  }
});

test('磁盘失败、冲突耗尽和损坏数据不覆盖原记录', async () => {
  const original = disk.get(wb.WORKBENCH_KEY);
  failWrite = true;
  await assert.rejects(() => wb.addWorkbenchTodo('写入失败'), /fixture write failed/);
  failWrite = false;
  assert.equal(disk.get(wb.WORKBENCH_KEY), original);
  conflicts = 4;
  await assert.rejects(() => wb.addWorkbenchTodo('冲突失败'), /其他窗口更新/);
  assert.equal(disk.get(wb.WORKBENCH_KEY), original);
  disk.set(wb.WORKBENCH_KEY, '{broken');
  await assert.rejects(() => wb.addWorkbenchTodo('不覆盖损坏数据'));
  assert.equal(disk.get(wb.WORKBENCH_KEY), '{broken');
  disk.set(wb.WORKBENCH_KEY, original!);
});

test('工作台容量、字段白名单与损坏数据校验', async () => {
  const original = wb.parseWorkbench(disk.get(wb.WORKBENCH_KEY)!);
  const item = original.todos[0];
  for (const patch of [{ version: 2 }, { celebrations: 1 }, { seen: ['other'] },
    { seen: [notice.id, notice.id] }, { todos: [{ ...item, text: '' }] },
    { todos: [{ ...item, id: '<bad>' }] }, { todos: [{ ...item, day: 'bad' }] },
    { todos: [item, item] }]) {
    assert.throws(() => wb.parseWorkbench(JSON.stringify({ ...original, ...patch })));
  }
  const full = { ...original, todos: Array.from({ length: 50 }, (_, index) => ({ ...item, id: `todo-${index}` })) };
  disk.set(wb.WORKBENCH_KEY, JSON.stringify(full));
  await assert.rejects(() => wb.addWorkbenchTodo('满了'), /最多保留50/);
  const seen = { ...original, seen: Array.from({ length: 256 }, (_, index) => `annual:${1970 + index}`) };
  disk.set(wb.WORKBENCH_KEY, JSON.stringify(seen));
  await assert.rejects(() => wb.claimCalendarNotice(notice), /提醒记录已满/);
  const safe = wb.parseWorkbench(JSON.stringify({ ...original, secret: 'discard', todos: [{ ...item, secret: 'discard' }] }));
  assert.ok(!JSON.stringify(safe).includes('discard'));
  disk.set(wb.WORKBENCH_KEY, JSON.stringify(original));
});

test('工作台和精灵入口仅分发本地事件', () => {
  const events: Event[] = [];
  window.dispatchEvent = (event: Event) => { events.push(event); return true; };
  wb.openPersonalWorkbench(2025);
  wb.celebrateWithCompanion(notice, true);
  assert.equal(events[0].type, wb.WORKBENCH_OPEN_EVENT);
  assert.deepEqual((events[0] as CustomEvent).detail, { year: 2025 });
  assert.equal(events[1].type, wb.COMPANION_CALENDAR_EVENT);
  assert.deepEqual((events[1] as CustomEvent).detail, { ...notice, manual: true });
});

test('真实预算前置函数：坏年度不阻断，费用达限和核心损坏仍拒绝', async () => {
  const { appendUsage, USAGE_LEDGER_KEY } = await import('../api/usageLedger');
  const { assertFreshGlobalUsageBudget, USAGE_BUDGET_KEY, UsageBudgetExceeded, UsageBudgetUnavailable } = await import('../api/usageBudget');
  const now = +new Date(2026, 10, 24);
  const event = { providerId: 'fixture', model: 'fixture', probe: false, outcome: 'success' as const,
    durationMs: 1, usage: { inputTokens: 1000000, outputTokens: 0 } };
  const price = { inputPerMillion: 2, outputPerMillion: 0 };
  const ledger = { ...appendUsage({ entries: [], expiredRequests: 0, omittedRequests: 0 }, event, 'development', undefined, price, now), annualCoding: { damaged: 'retain-original' } };
  disk.set(USAGE_BUDGET_KEY, JSON.stringify({ daily: 3 }));
  disk.set(USAGE_LEDGER_KEY, JSON.stringify(ledger));
  await assertFreshGlobalUsageBudget(undefined, now);
  disk.set(USAGE_LEDGER_KEY, JSON.stringify(appendUsage(ledger, event, 'development', undefined, price, now)));
  await assert.rejects(() => assertFreshGlobalUsageBudget(undefined, now), UsageBudgetExceeded);
  disk.set(USAGE_LEDGER_KEY, JSON.stringify({ ...ledger, entries: [{ ...ledger.entries[0], cost: -1 }] }));
  await assert.rejects(() => assertFreshGlobalUsageBudget(undefined, now), UsageBudgetUnavailable);
});
