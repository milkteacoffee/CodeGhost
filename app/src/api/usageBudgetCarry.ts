export const MAX_BUDGET_CARRY_DAYS = 60;
const DAY_MS = 86_400_000;

export interface UsageBudgetDay {
  day: string;
  requests: number;
  cost: number;
  unpricedRequests: number;
  uncertaintyUnits?: number;
}
export interface UsageBudgetCarry {
  days: UsageBudgetDay[];
  trackedRequests: number;
  unknownRequests: number;
}

function safeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}
function validDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) { return false; }
  const number = dayNumber(day);
  return Number.isFinite(number) && new Date(number * DAY_MS).toISOString().slice(0, 10) === day;
}

export function parseUsageBudgetCarry(value: unknown, omittedRequests: number): UsageBudgetCarry | undefined {
  if (value === undefined) { return undefined; }
  const carry = value as UsageBudgetCarry | null;
  if (!carry || !Array.isArray(carry.days) || carry.days.length > MAX_BUDGET_CARRY_DAYS
    || !safeCount(carry.trackedRequests) || !safeCount(carry.unknownRequests)
    || !Number.isSafeInteger(carry.trackedRequests + carry.unknownRequests)
    || carry.trackedRequests + carry.unknownRequests !== omittedRequests) {
    throw new Error('预算淘汰汇总结构损坏');
  }
  const seen = new Set<string>();
  let requests = 0;
  const days = carry.days.map(row => {
    if (!row || !validDay(row.day) || seen.has(row.day) || !safeCount(row.requests) || row.requests === 0
      || !safeCount(row.unpricedRequests) || row.unpricedRequests > row.requests
      || (row.uncertaintyUnits !== undefined && (!safeCount(row.uncertaintyUnits) || row.uncertaintyUnits > row.requests * 3))
      || typeof row.cost !== 'number' || !Number.isFinite(row.cost) || row.cost < 0) {
      throw new Error('预算淘汰日汇总损坏');
    }
    seen.add(row.day);
    requests += row.requests;
    return { day: row.day, requests: row.requests, cost: row.cost, unpricedRequests: row.unpricedRequests,
      ...(row.uncertaintyUnits !== undefined ? { uncertaintyUnits: row.uncertaintyUnits } : {}) };
  });
  if (!Number.isSafeInteger(requests) || requests > carry.trackedRequests) {
    throw new Error('预算淘汰请求计数损坏');
  }
  return { days, trackedRequests: carry.trackedRequests, unknownRequests: carry.unknownRequests };
}

export function carryOmittedUsage(input: {
  previous?: UsageBudgetCarry;
  omittedRequests: number;
  omitted: Array<UsageBudgetDay & { failures?: number; cancelledRequests?: number; estimatedRequests?: number }>;
  today: string;
}): UsageBudgetCarry | undefined {
  const { previous, omittedRequests, omitted, today } = input;
  if (!previous && omittedRequests === 0 && omitted.length === 0) { return undefined; }
  const carry = parseUsageBudgetCarry(previous, omittedRequests)
    ?? { days: [], trackedRequests: 0, unknownRequests: omittedRequests };
  const cutoff = dayNumber(today) - MAX_BUDGET_CARRY_DAYS + 1;
  const days = new Map(carry.days.filter(row => dayNumber(row.day) >= cutoff)
    .map(row => [row.day, { ...row }]));
  for (const row of omitted) {
    carry.trackedRequests += row.requests;
    if (dayNumber(row.day) < cutoff) { continue; }
    const total = days.get(row.day) ?? { day: row.day, requests: 0, cost: 0, unpricedRequests: 0 };
    total.requests += row.requests;
    total.cost += row.cost;
    total.unpricedRequests += row.unpricedRequests;
    const previousUnits = total.uncertaintyUnits ?? (total.requests - row.requests) * 3;
    total.uncertaintyUnits = previousUnits + (row.uncertaintyUnits ?? row.unpricedRequests + (row.failures ?? 0) + (row.cancelledRequests ?? 0) + (row.estimatedRequests ?? 0));
    days.set(row.day, total);
  }
  carry.days = [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
  const nextOmitted = omittedRequests + omitted.reduce((total, row) => total + row.requests, 0);
  return parseUsageBudgetCarry(carry, nextOmitted);
}
