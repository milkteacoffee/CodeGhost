import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';
import { readAnnualCoding } from '../api/annualCoding';
import { evaluateUsageBudget } from '../api/usageBudget';
import { exportUsage } from '../api/usageExport';
import { createWorkbenchReminderCheck, nextWorkbenchDayDelay } from '../api/workbenchReminders';
import type { WorkbenchState } from '../api/workbenchState';

const now = +new Date(2026, 10, 24);
const event = { providerId: 'fixture', model: 'fixture', probe: false, outcome: 'success' as const,
  durationMs: 1, usage: { inputTokens: 1000000, outputTokens: 0 } };
const prices = { inputPerMillion: 2, outputPerMillion: 0 };
const base = () => appendUsage({ entries: [], expiredRequests: 0, omittedRequests: 0 }, event, 'development', undefined, prices, now);

test('辅助年度数据损坏不阻断合法核心费用，追加保留原值与中断标记', () => {
  for (const damaged of [null, 'raw-marker', { prompt: 'fixture-private-marker' }, [{ year: -1 }]]) {
    const ledger = parseUsageLedger(JSON.stringify({ ...base(), annualCoding: damaged }));
    assert.deepEqual(ledger.annualCoding, damaged);
    assert.equal(evaluateUsageBudget({ daily: 3 }, ledger, now)[0].spent, 2);
    assert.equal(evaluateUsageBudget({ daily: 3 }, ledger, now)[0].blocked, false);
    const next = appendUsage(ledger, event, 'development', undefined, prices, now);
    assert.equal(next.entries[0].cost, 4);
    assert.equal(next.entries[0].requests, 2);
    assert.deepEqual(next.annualCoding, damaged);
    assert.equal(next.annualCodingPaused, true);
    assert.equal(evaluateUsageBudget({ daily: 3 }, next, now)[0].blocked, true);
    assert.deepEqual(parseUsageLedger(JSON.stringify(next)), next);
    assert.equal(readAnnualCoding(next).unavailable, true);
    for (const format of ['json', 'csv'] as const) {
      assert.ok(!exportUsage(next, format, 7, now).includes('fixture-private-marker'));
    }
  }
});

test('恢复后继续标注部分统计，不把暂停期间数据补造进年度概要', () => {
  const original = base();
  const damaged = { ...original, annualCoding: {} };
  const paused = appendUsage(damaged, event, 'development', undefined, prices, now);
  const repaired = appendUsage({ ...paused, annualCoding: original.annualCoding }, event, 'development', undefined, prices, now);
  const snapshot = readAnnualCoding(repaired);
  assert.equal(snapshot.unavailable, false);
  assert.equal(snapshot.interrupted, true);
  assert.equal(snapshot.years[0].requests, 2, '仅累计恢复后的本次增量，不重算成完整历史');
  assert.equal(repaired.entries[0].requests, 3);
  assert.equal(snapshot.years[0].partial, true);
  const valid = readAnnualCoding(original);
  assert.equal(valid.unavailable, false);
  assert.equal(valid.interrupted, false);
  assert.equal(readAnnualCoding({ ...original, annualCoding: undefined }).years[0].partial, true);
  const preserved = JSON.stringify(repaired.annualCoding);
  readAnnualCoding(repaired);
  assert.equal(JSON.stringify(repaired.annualCoding), preserved);
});

test('年度容量用尽只暂停概要；核心账本损坏仍必须拒绝', () => {
  const full = Array.from({ length: 100 }, (_, index) => ({ ...readAnnualCoding(base()).years[0],
    year: 1970 + index, days: [`${1970 + index}-01-01`], months: [1, ...Array(11).fill(0)] }));
  const next = appendUsage({ ...base(), annualCoding: full }, event, 'development', undefined, prices, +new Date(2070, 0, 1));
  assert.equal(next.annualCodingPaused, true);
  assert.deepEqual(next.annualCoding, full);
  assert.equal(next.entries[0].cost, 2);
  const core = base();
  assert.throws(() => parseUsageLedger(JSON.stringify({ ...core, entries: [{ ...core.entries[0], cost: -1 }] })));
  assert.throws(() => evaluateUsageBudget({ daily: 3 }, { ...core, omittedRequests: -1 }, now));
});

function fixture() {
  const preferences: WorkbenchState = { version: 1, celebrations: true, seen: [], todos: [] };
  const counts = { annual: 0, claim: 0, revision: 0 };
  let years = [] as { year: number; requests: number }[];
  let revision = 0, fail = false, conflict = false, unreadable = false;
  const check = createWorkbenchReminderCheck({ preferences: () => preferences,
    annualRevision: () => { counts.revision++; return revision; },
    annualYears: () => { counts.annual++; if (unreadable) { throw new Error('fixture read failed'); } return years; },
    claim: async notice => {
      counts.claim++;
      if (fail) { throw new Error('fixture write failed'); }
      if (conflict || preferences.seen.includes(notice.id)) { return { changed: false }; }
      preferences.seen.push(notice.id); return { changed: true };
    },
  });
  return { preferences, counts, check, setYears: (value: typeof years) => { years = value; revision++; },
    fail: (value: boolean) => { fail = value; }, conflict: () => { conflict = true; },
    unreadable: (value: boolean) => { unreadable = value; } };
}

test('关闭提醒与已领取时零账本读取、零领取请求', async () => {
  const f = fixture();
  f.preferences.celebrations = false;
  await f.check(new Date(2026, 9, 24));
  assert.deepEqual(f.counts, { annual: 0, claim: 0, revision: 0 });
  f.preferences.celebrations = true;
  f.preferences.seen = ['annual:2025', 'programmer-day:2026'];
  await f.check(new Date(2026, 9, 24));
  assert.deepEqual(f.counts, { annual: 0, claim: 0, revision: 0 });
});

test('普通日期同日不重复解析，日期和真实内容变化后才重新检查', async () => {
  const f = fixture();
  f.setYears([{ year: 2026, requests: 2 }, { year: 2025, requests: 0 }]);
  await f.check(new Date(2026, 10, 24));
  await f.check(new Date(2026, 10, 24, 18));
  assert.equal(f.counts.annual, 1);
  assert.equal(f.counts.claim, 0);
  await f.check(new Date(2026, 10, 25));
  assert.equal(f.counts.annual, 2);
  f.setYears([{ year: 2025, requests: 1 }]);
  assert.equal((await f.check(new Date(2026, 10, 25)))?.id, 'annual:2025');
  assert.equal(f.counts.annual, 3);
  await f.check(new Date(2026, 10, 25));
  assert.equal(f.counts.annual, 3);
  assert.equal(f.counts.claim, 1);
});

test('元旦即使无数据也提醒；1024优先、去重且不先扫描历史', async () => {
  const jan = fixture();
  assert.equal((await jan.check(new Date(2027, 0, 1)))?.id, 'annual:2026');
  assert.equal(jan.counts.annual, 0);
  const oct = fixture(); oct.setYears([{ year: 2025, requests: 3 }]);
  assert.equal((await oct.check(new Date(2026, 9, 24)))?.id, 'programmer-day:2026');
  assert.equal(oct.counts.annual, 0);
  assert.equal((await oct.check(new Date(2026, 9, 24)))?.id, 'annual:2025');
  await oct.check(new Date(2026, 9, 24));
  assert.equal(oct.counts.claim, 2);
  assert.equal((await oct.check(new Date(2027, 9, 24)))?.id, 'programmer-day:2027');
});

test('领取失败可重试、其他窗口已领取不重复；读取故障不反复扫描', async () => {
  const failed = fixture(); failed.fail(true);
  await assert.rejects(() => failed.check(new Date(2027, 0, 1)), /fixture write failed/);
  failed.fail(false);
  assert.equal((await failed.check(new Date(2027, 0, 1)))?.id, 'annual:2026');
  const conflict = fixture(); conflict.conflict();
  assert.equal(await conflict.check(new Date(2027, 0, 1)), undefined);
  await conflict.check(new Date(2027, 0, 1));
  assert.equal(conflict.counts.claim, 1);
  const read = fixture(); read.unreadable(true);
  await read.check(new Date(2026, 10, 24)); await read.check(new Date(2026, 10, 24));
  assert.equal(read.counts.annual, 1);
  read.unreadable(false); read.setYears([{ year: 2025, requests: 2 }]);
  assert.equal((await read.check(new Date(2026, 10, 24)))?.id, 'annual:2025');
});

test('下一本地午夜只安排一次，跨年、毫秒边界和夏令时正确', () => {
  assert.equal(nextWorkbenchDayDelay(new Date(2026, 11, 31, 23, 59, 59, 999)), 1);
  assert.throws(() => nextWorkbenchDayDelay(new Date(NaN)), /日期无效/);
  for (const [month, day, hours] of [[2, 10, 23], [10, 3, 25]]) {
    const source = `import {nextWorkbenchDayDelay} from './src/api/workbenchReminders.ts'; console.log(nextWorkbenchDayDelay(new Date(2024,${month},${day}))/3600000)`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source],
      { env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(Number(result.stdout.trim()), hours);
  }
});
