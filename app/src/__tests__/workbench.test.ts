import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendUsage, parseUsageLedger, type UsageLedger } from '../api/usageLedger';
import { addAnnualCoding, annualCodingMarkdown, parseAnnualCoding, seedAnnualCoding } from '../api/annualCoding';
import { calendarNotices, normalizeCalendarNotice, workbenchDay } from '../api/workbenchCalendar';

const event = { providerId: 'fixture', model: 'fixture', probe: false, outcome: 'success' as const,
  durationMs: 1, usage: { inputTokens: 1000000, outputTokens: 10 } };
const prices = { inputPerMillion: 2, outputPerMillion: 0 };
const empty = (): UsageLedger => ({ entries: [], expiredRequests: 0, omittedRequests: 0 });
const record = (ledger = empty(), date = new Date(2026, 0, 1)) => appendUsage(ledger, event, 'development', undefined, prices, +date);

test('元旦回顾上一年、1024准确日期、相邻日期和本地跨年', () => {
  assert.equal(calendarNotices(new Date(2027, 0, 1, 0, 1), false)[0].id, 'annual:2026');
  assert.deepEqual(calendarNotices(new Date(2026, 11, 31), false), []);
  assert.deepEqual(calendarNotices(new Date(2026, 9, 23), false), []);
  assert.deepEqual(calendarNotices(new Date(2026, 9, 25), false), []);
  const festival = calendarNotices(new Date(2026, 9, 24), false)[0];
  assert.equal(festival.id, 'programmer-day:2026');
  assert.match(festival.speech, /今天是1024程序员节，记得给自己放放假/);
  assert.equal(calendarNotices(new Date(2026, 6, 2), true)[0].id, 'annual:2025');
  assert.equal(workbenchDay(new Date(2027, 0, 1)), '2027-01-01');
  assert.throws(() => workbenchDay(new Date(NaN)), /日期无效/);
  assert.throws(() => calendarNotices(new Date(NaN), false));
});

test('桌面节日载荷白名单重建文案，不信任任意标题和正文', () => {
  const value = normalizeCalendarNotice({ id: 'annual:2026', year: 2026, kind: 'annual', speech: 'secret', title: 'secret' })!;
  assert.match(value.title, /2026 年度/);
  assert.ok(!JSON.stringify(value).includes('secret'));
  assert.match(normalizeCalendarNotice({ id: 'programmer-day:2026', year: 2026, kind: 'programmer-day' })!.speech, /放放假/);
  for (const invalid of [null, {}, 'text', { id: 'annual:2025', kind: 'annual', year: 2026 },
    { id: 'other:2026', kind: 'other', year: 2026 }, { id: 'annual:1969', kind: 'annual', year: 1969 }]) {
    assert.equal(normalizeCalendarNotice(invalid), undefined);
  }
});

test('年度累计保留跨60天和跨年数据；详细台账按原约定过期', () => {
  let ledger = record();
  ledger = record(ledger, new Date(2026, 3, 4));
  ledger = record(ledger, new Date(2027, 0, 1));
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.expiredRequests, 2);
  assert.equal(ledger.annualCoding?.[0].requests, 2);
  assert.deepEqual(ledger.annualCoding?.[0].days, ['2026-01-01', '2026-04-04']);
  assert.equal(ledger.annualCoding?.[0].months[3], 1);
  assert.equal(ledger.annualCoding?.[0].cost, 4);
  assert.equal(ledger.annualCoding?.[0].partial, false);
  assert.equal(ledger.annualCoding?.[1].year, 2027);
  assert.deepEqual(parseUsageLedger(JSON.stringify(ledger)), ledger);
});

test('同桶多次、失败取消、用途过滤和回执重放不重复累计', () => {
  let ledger = record();
  for (const outcome of ['failure', 'cancelled'] as const) {
    ledger = appendUsage(ledger, { ...event, outcome }, 'development', undefined, prices, +new Date(2026, 0, 1));
  }
  for (const purpose of ['chat', 'compaction', 'memory', 'generation', 'probe'] as const) {
    ledger = appendUsage(ledger, event, purpose, undefined, null, +new Date(2026, 0, 1));
  }
  ledger = appendUsage(ledger, { ...event, probe: true }, 'development', undefined, null, +new Date(2026, 0, 1));
  for (const purpose of ['planning', 'review', 'subagent'] as const) {
    ledger = appendUsage(ledger, event, purpose, undefined, null, +new Date(2026, 0, 1));
  }
  const receipt = { ...event, requestId: 'unique-fixture', requestDay: '2026-01-01' };
  ledger = appendUsage(ledger, receipt, 'development', undefined, prices, +new Date(2026, 0, 1));
  const prior = structuredClone(ledger);
  assert.equal(appendUsage(ledger, receipt, 'development', undefined, prices, +new Date(2026, 0, 1)), ledger);
  assert.deepEqual(ledger, prior);
  const summary = ledger.annualCoding![0];
  assert.equal(summary.requests, 7);
  assert.equal(summary.failures, 1);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.cost, 4);
  assert.equal(summary.unpriced, 3);
  assert.equal(summary.days.length, 1);
});

test('升级仅迁移已有记录且明确标部分，无旧记录不伪造', () => {
  const ledger = record(undefined, new Date(2026, 10, 1));
  const legacy = { ...ledger, annualCoding: undefined, expiredRequests: 500 };
  const next = record(legacy, new Date(2026, 10, 1));
  assert.equal(next.annualCoding![0].requests, 2);
  assert.equal(next.annualCoding![0].partial, true);
  assert.equal(seedAnnualCoding([]).length, 0);
  assert.equal(parseAnnualCoding(undefined), undefined);
  assert.match(annualCodingMarkdown(2025), /不代表你没有编码/);
  assert.match(annualCodingMarkdown(2026, next.annualCoding![0]), /部分本地记录/);
  assert.match(annualCodingMarkdown(2026, next.annualCoding![0]), /不等于完成任务/);
  assert.match(annualCodingMarkdown(2026, record().annualCoding![0]), /仅覆盖本机/);
});

test('年度记录严格校验、字段白名单、容量和安全整数', () => {
  const original = record().annualCoding![0];
  for (const patch of [{ year: 1969 }, { cost: -1 }, { requests: -1 }, { partial: 'true' },
    { days: ['2026-02-30'] }, { days: ['2026-99-99'] }, { days: ['2025-01-01'] },
    { days: [original.days[0], original.days[0]] }, { months: [1] }, { months: Array(12).fill(1) },
    { failures: 2 }, { cancelled: 2 }, { estimated: 2 }, { unpriced: 2 }, { inputTokens: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => parseAnnualCoding([{ ...original, ...patch }]));
  }
  assert.throws(() => parseAnnualCoding([original, original]));
  assert.throws(() => parseAnnualCoding({}));
  assert.throws(() => parseAnnualCoding(Array(101).fill(original)));
  const safe = parseAnnualCoding([{ ...original, prompt: 'secret', path: 'secret' }]);
  assert.ok(!JSON.stringify(safe).includes('secret'));
  const full = Array.from({ length: 100 }, (_, index) => ({ ...original, year: 1970 + index,
    days: [`${1970 + index}-01-01`] }));
  assert.throws(() => addAnnualCoding(full, { ...record().entries[0], day: '2070-01-01' }), /容量/);
  const snapshot = structuredClone(original);
  addAnnualCoding([original], record().entries[0]);
  assert.deepEqual(original, snapshot, '纯归集不得修改调用方');
});
