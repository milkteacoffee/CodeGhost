import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
const disk = new Map();
const local = new Map();
let intercept;
const base = createPersistentKvFixture(async command => { throw new Error(`unexpected ${command}`); }, disk);
const invoke = async (command, args) => { if (intercept) await intercept(command, args); return base(command, args); };
Object.assign(globalThis, { localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const kv = await import('../src/api/persistentKv.ts');
const budgets = await import('../src/api/usageBudget.ts');
const config = await import('../src/api/providerConfig.ts');
const ledgerApi = await import('../src/api/usageLedger.ts');
const api = await import('../src/api/usageReservations.ts');
const stateApi = await import('../src/api/usageReservationState.ts');
const balance = await import('../src/api/usageReservationBalance.ts');
const { estimateUsageReservation } = await import('../src/api/usageReservationPolicy.ts');
const { accountRequestUsage } = await import('../src/api/usageAccounting.ts');
const { exportUsageReservations } = await import('../src/api/usageReservationExport.ts');
const { TaskUsageBudget, TaskBudgetPaused } = await import('../src/api/taskUsageBudget.ts');
const prices = { inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 1, cacheWritePerMillion: 3, multiplier: 1.5, currency: 'CNY' };
const input = { providerId: 'qwen', model: 'fixture', messages: [{ role: 'user', content: 'fixture prompt never stored' }], tools: [], maxOutputTokens: 100 };
const estimate = estimateUsageReservation(input.messages, [], prices, 100).amount;
const rows = async () => { const data = await api.readSharedUsageBudget(); return balance.evaluateSharedUsageBudget(data.budget, data.ledger, data.state); };
const state = () => stateApi.parseUsageReservations(disk.get(stateApi.USAGE_RESERVATIONS_KEY) ?? null);
const saveBudget = async value => { kv.persistentStorage.setItem(budgets.USAGE_BUDGET_KEY, JSON.stringify(value)); await kv.flushPersistentKv(); };
const event = (ticket, usage = { inputTokens: 10, outputTokens: 2 }, outcome = 'success') => ({ ...api.usageReservationMetadata(ticket), providerId: 'qwen', model: 'fixture', probe: false, outcome, durationMs: 1, usage });
beforeEach(async () => {
  intercept = undefined;
  kv.persistentStorage.setItem(stateApi.USAGE_RESERVATIONS_KEY, JSON.stringify(stateApi.emptyUsageReservations()));
  kv.persistentStorage.setItem(ledgerApi.USAGE_LEDGER_KEY, JSON.stringify(ledgerApi.parseUsageLedger(null)));
  config.saveProviderOverride('qwen', { enabled: true, models: ['fixture'], pricing: { fixture: prices } });
  await saveBudget({ daily: 10, monthly: 20 });
});
test('同时在途按金额共享预占，不重复花掉同一余额', async () => {
  await saveBudget({ daily: estimate * 1.5, monthly: 20 });
  const results = await Promise.allSettled([api.reserveUsageRequest(input), api.reserveUsageRequest(input), api.reserveUsageRequest(input)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof budgets.UsageBudgetExceeded).length, 2);
  assert.equal(state().requests.length, 1);
  assert.equal((await rows())[0].reserved, estimate);
  assert.ok(!JSON.stringify(state()).includes('fixture prompt'));
});
test('同一快照之外预算收紧或台账新增必须重算，不覆盖对方变化', async () => {
  let changed = false;
  intercept = async command => { if (!changed && command === 'persistent_kv_compare_exchange_guarded') { changed = true; disk.set(budgets.USAGE_BUDGET_KEY, '{"daily":0}'); } };
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetExceeded);
  assert.equal(state().requests.length, 0);
  assert.equal(JSON.parse(disk.get(budgets.USAGE_BUDGET_KEY)).daily, 0);
});
test('结算先于台账也保留成本，台账回执落盘后不重复占用', async () => {
  const ticket = await api.reserveUsageRequest(input);
  await api.markUsageRequestSent(ticket);
  const observed = event(ticket);
  await api.finishUsageRequest(ticket, observed);
  const cost = state().requests[0].cost;
  assert.ok(cost > 0);
  assert.equal((await rows())[0].spent, cost);
  accountRequestUsage(observed, 'development', 'session-fixture'); await kv.flushPersistentKv();
  assert.equal((await rows())[0].spent, cost);
  assert.equal((await rows())[0].reserved, 0);
  accountRequestUsage(observed, 'development', 'session-fixture'); await kv.flushPersistentKv();
  await api.finishUsageRequest(ticket, event(ticket, { outputTokens: 2, inputTokens: 10 }));
  assert.equal(ledgerApi.parseUsageLedger(disk.get(ledgerApi.USAGE_LEDGER_KEY)).entries[0].requests, 1);
  assert.equal(state().requests[0].status, 'settled');
  assert.equal((await rows())[0].spent, cost);
});
test('台账先落盘的崩溃切点仍保守占用，结算之后只计算一次', async () => {
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  accountRequestUsage(event(ticket), 'development'); await kv.flushPersistentKv();
  assert.ok((await rows())[0].occupied >= estimate);
  await api.finishUsageRequest(ticket, event(ticket));
  const data = await api.readSharedUsageBudget();
  assert.equal((await rows())[0].occupied, data.ledger.entries[0].cost);
});
for (const outcome of ['failure', 'cancelled']) test(`${outcome}不记成供应商免费，重启后保留预占并暂停`, async () => {
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  const observed = event(ticket, undefined, outcome); delete observed.usage;
  await api.finishUsageRequest(ticket, observed);
  accountRequestUsage(observed, 'development'); await kv.flushPersistentKv();
  assert.equal(state().requests[0].status, 'uncertain');
  assert.ok((await rows())[0].unavailable);
  assert.equal((await rows())[0].occupied, estimate);
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetUnavailable);
  const restored = stateApi.parseUsageReservations(JSON.stringify(state()));
  assert.equal(restored.requests[0].reserved, estimate);
  await assert.rejects(() => api.reconcileUsageReservation(ticket.requestId, 0, 'bill-0', false));
  await api.reconcileUsageReservation(ticket.requestId, 0, 'bill-0', true);
  assert.equal((await rows())[0].unavailable, false);
  assert.equal(state().requests[0].audits.length, 1);
  await api.reserveUsageRequest(input);
});
test('发送前取消安全释放，发送后取消不释放', async () => {
  const ticket = await api.reserveUsageRequest(input); await api.releaseUnsentUsageRequest(ticket);
  assert.equal((await rows())[0].occupied, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => api.markUsageRequestSent(ticket, controller.signal));
  assert.equal(state().requests[0].status, 'released');
  const sent = await api.reserveUsageRequest(input); await api.markUsageRequestSent(sent); await api.releaseUnsentUsageRequest(sent);
  assert.equal(state().requests[1].status, 'sent');
  assert.equal((await rows())[0].reserved, estimate);
});
test('崩溃遗留已发送记录过期只提示核对，不靠TTL释放', async () => {
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  const data = await api.readSharedUsageBudget();
  const afterCrash = balance.evaluateSharedUsageBudget(data.budget, data.ledger, stateApi.parseUsageReservations(JSON.stringify(data.state)), Date.now() + 660000);
  assert.ok(afterCrash[0].unavailable); assert.equal(afterCrash[0].reserved, estimate);
});
test('真实用量超过预占完整记账，不能截成预约金额', async () => {
  await saveBudget({ daily: 1 });
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  await api.finishUsageRequest(ticket, event(ticket, { inputTokens: 1000000, outputTokens: 1 }));
  assert.ok((await rows())[0].spent > 3);
  assert.ok((await rows())[0].blocked);
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetExceeded);
});
test('估算或缺失用量保留占用，明确不限额时不伪造金额上界', async () => {
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  await api.finishUsageRequest(ticket, event(ticket, { inputTokens: 10, outputTokens: 2, estimated: true }));
  assert.equal(state().requests[0].status, 'uncertain');
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetUnavailable);
  await saveBudget({});
  assert.equal(await api.reserveUsageRequest(input), undefined);
});
test('人工核对后迟到的不同金额重新待核对，不悄悄覆盖审计', async () => {
  const ticket = await api.reserveUsageRequest(input); await api.markUsageRequestSent(ticket);
  await api.reconcileUsageReservation(ticket.requestId, 0, 'confirmed-no-charge', true);
  await api.finishUsageRequest(ticket, event(ticket));
  assert.equal(state().requests[0].status, 'uncertain');
  assert.equal(state().requests[0].audits[0].cost, 0);
  assert.ok(state().requests[0].cost > 0);
  await api.reconcileUsageReservation(ticket.requestId, state().requests[0].cost, 'late-bill', true);
  assert.equal(state().requests[0].audits.length, 2);
});
test('未知单价、异币种、多模态、媒体和未保存配置有限额时拒绝', async () => {
  for (const invalid of [null, { ...prices, currency: 'USD' }, { outputPerMillion: 1, currency: 'CNY' }]) assert.throws(() => estimateUsageReservation(input.messages, [], invalid), budgets.UsageBudgetUnavailable);
  assert.throws(() => estimateUsageReservation([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }], [], prices), budgets.UsageBudgetUnavailable);
  await assert.rejects(() => api.assertUnboundedUsageRequest(undefined, '媒体生成'), budgets.UsageBudgetUnavailable);
  await saveBudget({}); await api.assertUnboundedUsageRequest(undefined, '未保存配置探测');
});
test('同一任务跨实例共享额度，新任务独立，续额需明确确认', async () => {
  await saveBudget({});
  const task = { id: 'stable-task', limit: estimate * 1.5 };
  await api.reserveUsageRequest({ ...input, task });
  await assert.rejects(() => api.reserveUsageRequest({ ...input, task: { ...task } }), api.SharedTaskBudgetExceeded);
  await api.reserveUsageRequest({ ...input, task: { id: 'new-task', limit: task.limit } });
  let notice; const budget = new TaskUsageBudget(task.limit, async value => { notice = value; return true; }, task.id);
  await budget.extendReservation(estimate, estimate);
  assert.equal(notice.requested, estimate);
  await api.reserveUsageRequest({ ...input, task: budget.reservationContext() });
  const denied = new TaskUsageBudget(task.limit, async () => false, task.id);
  await assert.rejects(() => denied.extendReservation(estimate, estimate), TaskBudgetPaused);
});
test('历史失败或未知价格需显式补记，淘汰后仍不丢未知费用', async () => {
  const old = ledgerApi.appendUsage(ledgerApi.parseUsageLedger(null), { providerId: 'qwen', model: 'old', probe: false, outcome: 'failure', durationMs: 1 }, 'development');
  kv.persistentStorage.setItem(ledgerApi.USAGE_LEDGER_KEY, JSON.stringify(old)); await kv.flushPersistentKv();
  assert.ok((await rows())[0].unavailable);
  await api.reconcileUsageHistory(old.entries[0].day, 0.5, 'old-bill', true);
  assert.equal((await rows())[0].unavailable, false); assert.equal((await rows())[0].spent, 0.5);
  await assert.rejects(() => api.reconcileUsageHistory(old.entries[0].day, 0.5, 'duplicate', true));
});
test('损坏预约簿拒绝且不覆盖原字节；匿名导出不含输入、身份或备注', async () => {
  disk.set(stateApi.USAGE_RESERVATIONS_KEY, '{broken');
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetUnavailable);
  assert.equal(disk.get(stateApi.USAGE_RESERVATIONS_KEY), '{broken');
  disk.set(stateApi.USAGE_RESERVATIONS_KEY, JSON.stringify(stateApi.emptyUsageReservations()));
  const ticket = await api.reserveUsageRequest(input); await api.reconcileUsageReservation(ticket.requestId, 0, 'sensitive-reference', true);
  const report = exportUsageReservations(state());
  for (const text of ['fixture prompt', 'sensitive-reference', 'qwen', 'fixture', ticket.requestId]) assert.ok(!report.includes(text), text);
  assert.equal(JSON.parse(report).requests.length, 1);
});
test('价格快照竞争重算而不是用旧单价预占', async () => {
  let changed = false;
  intercept = async command => {
    if (!changed && command === 'persistent_kv_compare_exchange_guarded') {
      changed = true;
      const provider = JSON.parse(disk.get('codeghost.provider-config.v1'));
      provider.providers.qwen.pricing.fixture.outputPerMillion *= 2;
      disk.set('codeghost.provider-config.v1', JSON.stringify(provider));
    }
  };
  const ticket = await api.reserveUsageRequest(input);
  assert.equal(ticket.budgetPricing.outputPerMillion, prices.outputPerMillion * 2);
  assert.ok(state().requests[0].reserved > estimate);
});
test('跨日精确结算留在发起日，跨月未确认请求不能静默释放', async () => {
  const began = new Date(2026, 8, 30, 23, 59).getTime();
  const ticket = await api.reserveUsageRequest({ ...input, now: began });
  await api.markUsageRequestSent(ticket);
  let data = await api.readSharedUsageBudget();
  const nextMonth = balance.evaluateSharedUsageBudget(data.budget, data.ledger, data.state, new Date(2026, 9, 1, 12).getTime());
  assert.equal(nextMonth[0].spent, 0);
  assert.equal(nextMonth[0].reserved, 0);
  assert.equal(data.state.requests[0].status, 'sent');
  data.state.requests[0].status = 'uncertain';
  assert.equal(balance.evaluateSharedUsageBudget(data.budget, data.ledger, data.state, new Date(2026, 9, 1, 12).getTime())[0].unavailable, true);
  await api.finishUsageRequest(ticket, event(ticket));
  accountRequestUsage(event(ticket), 'development'); await kv.flushPersistentKv();
  data = await api.readSharedUsageBudget();
  assert.equal(data.ledger.entries[0].day, ticket.requestDay);
  assert.equal(balance.evaluateSharedUsageBudget(data.budget, data.ledger, data.state, new Date(2026, 9, 1, 12).getTime())[0].spent, 0);
});
test('容量满和不可表示的时间戳拒绝准入，原预约不丢失', async () => {
  const ticket = await api.reserveUsageRequest(input);
  const full = state();
  const original = full.requests[0];
  full.requests = Array.from({ length: 16384 }, (_, index) => ({ ...original, id: `capacity-${index}`, status: 'released' }));
  const raw = JSON.stringify(full);
  disk.set(stateApi.USAGE_RESERVATIONS_KEY, raw);
  await assert.rejects(() => api.reserveUsageRequest(input), budgets.UsageBudgetUnavailable);
  assert.equal(disk.get(stateApi.USAGE_RESERVATIONS_KEY), raw);
  original.createdAt = Number.MAX_SAFE_INTEGER;
  original.updatedAt = Number.MAX_SAFE_INTEGER;
  assert.throws(() => stateApi.parseUsageReservations(JSON.stringify({ ...full, requests: [original] })), /记录损坏/);
  assert.ok(ticket.requestId);
});
