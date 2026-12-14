import { endpointStatsDay } from './providerStats';
import { parseUsageLedger, type UsageLedger } from './usageLedger';

/** Display-only summary of the existing local ledger; never alters pricing or budget decisions. */
export function summarizeDailyUsage(ledger: UsageLedger, now = Date.now()) {
  const data = parseUsageLedger(JSON.stringify(ledger));
  const day = endpointStatsDay(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('用量日期无效');
  const total = { day, cost: 0, requests: 0, unpriced: 0, estimated: 0, failures: 0, cancelled: 0,
    omitted: data.omittedRequests, expired: data.expiredRequests };
  for (const row of data.entries) {
    if (row.day !== day) continue;
    total.cost += row.cost;
    total.requests += row.requests;
    total.unpriced += row.unpricedRequests;
    total.estimated += row.estimatedRequests;
    total.failures += row.failures;
    total.cancelled += row.cancelledRequests;
  }
  if (!Number.isFinite(total.cost) || ![total.requests, total.unpriced, total.estimated, total.failures, total.cancelled]
    .every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('今日用量汇总超出安全范围');
  return total;
}

export function dailyUsagePresentation(ledger: UsageLedger, now = Date.now()) {
  const total = summarizeDailyUsage(ledger, now);
  const amount = total.cost > 0 && total.cost < 0.0001 ? '< ¥0.0001' : `¥${total.cost.toFixed(4)}`;
  const label = total.requests === 0 ? '今日暂无记录'
    : total.unpriced > 0 && total.cost === 0 ? '今日金额待补全' : `今日约 ${amount}`;
  const notes = [total.unpriced ? `${total.unpriced}次未定价` : '', total.estimated ? `${total.estimated}次用量估算` : '',
    total.omitted ? '记录有缺失' : ''].filter(Boolean);
  const description = [
    `${total.day} 本机已记录 ${total.requests} 次请求，已计价约 ${amount}。`,
    `${total.unpriced} 次未定价；${total.estimated} 次用量为估算；${total.failures} 次失败；${total.cancelled} 次取消。`,
    '按本机录入单价估算，非厂商账单；未定价、失败、取消及在途请求可能另有费用。',
    `历史容量淘汰 ${total.omitted} 次、过期 ${total.expired} 次，统计可能不完整。点击查看用量和花费上限。`,
  ].join('\n');
  return { ...total, label, note: notes.join(' · '), description };
}
