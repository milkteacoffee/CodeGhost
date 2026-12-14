import type { UsageEntry, UsageLedger } from './usageLedger';

const MAX_ANNUAL_YEARS = 100;
const MONTH_COUNT = 12;
const MAX_YEAR_DAYS = 366;
const CODING_PURPOSES = new Set(['development', 'planning', 'subagent', 'review']);
const COUNT_FIELDS = ['requests', 'failures', 'cancelled', 'inputTokens', 'outputTokens', 'estimated', 'unpriced'] as const;

function validAnnualDay(day: unknown, year: number): day is string {
  if (typeof day !== 'string' || !day.startsWith(`${year}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) { return false; }
  const timestamp = Date.parse(day + 'T12:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day;
}

export interface AnnualCodingYear {
  year: number;
  days: string[];
  months: number[];
  requests: number;
  failures: number;
  cancelled: number;
  inputTokens: number;
  outputTokens: number;
  estimated: number;
  unpriced: number;
  cost: number;
  partial: boolean;
}

export interface AnnualCodingSnapshot {
  years: AnnualCodingYear[];
  unavailable: boolean;
  interrupted: boolean;
}

/** 年度展示独立降级，暂停期间不补造历史；修复后仍标注记录可能不完整。 */
export function readAnnualCoding(ledger: Pick<UsageLedger, 'entries' | 'annualCoding' | 'annualCodingPaused'>): AnnualCodingSnapshot {
  try {
    const years = parseAnnualCoding(ledger.annualCoding) ?? seedAnnualCoding(ledger.entries);
    return { years: ledger.annualCodingPaused ? years.map(row => ({ ...row, partial: true })) : years,
      unavailable: false, interrupted: ledger.annualCodingPaused === true };
  } catch {
    return { years: [], unavailable: true, interrupted: true };
  }
}

/** 年度只保留不含会话、模型和路径的汇总，不延长详细请求记录保留期。 */
export function parseAnnualCoding(value: unknown): AnnualCodingYear[] | undefined {
  if (value === undefined) { return undefined; }
  if (!Array.isArray(value) || value.length > MAX_ANNUAL_YEARS) { throw new Error('年度编码记录格式无效'); }
  const years = value.map((row): AnnualCodingYear => {
    if (!row || !Number.isInteger(row.year) || row.year < 1970 || row.year > 9999
      || typeof row.partial !== 'boolean' || !Number.isFinite(row.cost) || row.cost < 0
      || !COUNT_FIELDS.every(field => Number.isSafeInteger(row[field]) && row[field] >= 0)
      || !Array.isArray(row.days) || row.days.length > MAX_YEAR_DAYS
      || !row.days.every((day: unknown) => validAnnualDay(day, row.year))
      || new Set(row.days).size !== row.days.length
      || !Array.isArray(row.months) || row.months.length !== MONTH_COUNT
      || !row.months.every((count: unknown) => Number.isSafeInteger(count) && Number(count) >= 0)
      || row.months.reduce((sum: number, count: number) => sum + count, 0) !== row.requests
      || row.failures + row.cancelled > row.requests || row.days.length > row.requests
      || row.estimated > row.requests || row.unpriced > row.requests) { throw new Error('年度编码统计损坏，原记录保留'); }
    return { year: row.year, days: [...row.days].sort(), months: [...row.months], cost: row.cost,
      partial: row.partial, ...Object.fromEntries(COUNT_FIELDS.map(field => [field, row[field]])) } as AnnualCodingYear;
  });
  if (new Set(years.map(row => row.year)).size !== years.length) { throw new Error('年度编码记录重复'); }
  return years;
}

/** 首次升级只能迁移仍在台账中的记录，明确标为部分数据，不能补造已过期历史。 */
export function seedAnnualCoding(entries: UsageEntry[]): AnnualCodingYear[] {
  return entries.reduce((years, row) => addAnnualCoding(years, row, true), [] as AnnualCodingYear[]);
}

/** 与同一个用量 CAS 事务一起累计；传入本次增量，沿用请求回执去重。 */
export function addAnnualCoding(previous: AnnualCodingYear[], row: UsageEntry, partial = false): AnnualCodingYear[] {
  if (!CODING_PURPOSES.has(row.purpose)) { return previous; }
  const year = Number(row.day.slice(0, 4));
  const years = previous.map(item => ({ ...item, days: [...item.days], months: [...item.months] }));
  let target = years.find(item => item.year === year);
  if (!target) {
    if (years.length >= MAX_ANNUAL_YEARS) { throw new Error('年度概要容量已满，原数据保留'); }
    target = { year, days: [], months: Array(MONTH_COUNT).fill(0), requests: 0, failures: 0, cancelled: 0,
      inputTokens: 0, outputTokens: 0, estimated: 0, unpriced: 0, cost: 0,
      partial: partial || row.day !== `${year}-01-01` };
    years.push(target);
  }
  target.days = [...new Set([...target.days, row.day])].sort();
  target.months[Number(row.day.slice(5, 7)) - 1] += row.requests;
  target.requests += row.requests;
  target.failures += row.failures;
  target.cancelled += row.cancelledRequests;
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
  target.estimated += row.estimatedRequests;
  target.unpriced += row.unpricedRequests;
  target.cost += row.cost;
  target.partial ||= partial;
  return parseAnnualCoding(years)!;
}

/** 生成可复制的本地回顾，不将请求次数伪装成代码行数、工时或已完成任务。 */
export function annualCodingMarkdown(year: number, data?: AnnualCodingYear): string {
  const header = `# ${year} 年度编码回顾\n\n`;
  if (!data) { return header + '本机没有这一年的编码协作记录；这不代表你没有编码。\n'; }
  return header + `和 CodeGhost 一起协作了 ${data.days.length} 天，记录 ${data.requests} 次开发相关请求。\n\n`
    + `- 输入 Token：${data.inputTokens}\n- 输出 Token：${data.outputTokens}\n`
    + `- 失败请求：${data.failures}\n- 取消请求：${data.cancelled}\n`
    + `- 已定价记录金额：¥${data.cost.toFixed(2)}；另有 ${data.unpriced} 次未定价、${data.estimated} 次含估算\n\n`
    + '统计来自本机开发、规划、审查与子任务请求，不含提示词、代码、路径。'
    + '请求次数不等于完成任务、提交数或代码行数；已定价金额不代表年度总消费。\n'
    + (data.partial ? '本年仅有部分本地记录，不能当作完整年度统计。\n' : '仅覆盖本机已记录活动。\n');
}
