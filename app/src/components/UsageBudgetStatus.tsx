import { useEffect, useState } from 'react';
import { persistentStorage, subscribePersistence } from '../api/persistentKv';
import { parseUsageBudget, USAGE_BUDGET_KEY } from '../api/usageBudget';
import { readCachedSharedUsageBudget } from '../api/usageReservations';
import { evaluateSharedUsageBudget } from '../api/usageReservationBalance';

export function UsageBudgetStatus() {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh(value => value + 1);
    const unsubscribe = subscribePersistence(update);
    const timer = setInterval(update, 60000);
    return () => { unsubscribe(); clearInterval(timer); };
  }, []);
  try {
    const budget = parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY));
    if (budget.daily === undefined && budget.monthly === undefined) return null;
    const { ledger, state } = readCachedSharedUsageBudget();
    const rows = evaluateSharedUsageBudget(budget, ledger, state).filter(row => row.near || row.blocked || row.unavailable || row.reserved > 0);
    if (!rows.length) return null;
    return <span className="resource-stat" role="status" aria-live="polite" title={rows.map(row =>
      `${row.scope === 'daily' ? '今天' : '本月'}花费：已记录 ¥${row.spent.toFixed(4)} / 上限 ¥${row.limit}；预占 ¥${row.reserved.toFixed(6)}；${row.unpriced} 次没有价格；${row.unavailable ? '存在待核对费用，已暂停新请求；' : ''}${row.incomplete ? '旧版淘汰金额缺失，无法核对上限，已暂停新请求；' : ''}正在处理的请求和估算可能让实际账单更高。这不是厂商账单的硬上限。`).join('\n')}>
      <strong>{rows.map(row => `${row.scope === 'daily' ? '今天' : '本月'}花费${row.blocked ? '已到上限' : row.unavailable ? '上限待核对' : row.near ? '快到上限' : '预占中'}`).join(' · ')}</strong>
    </span>;
  } catch { return <span className="resource-error" role="status">花费上限状态不可用</span>; }
}
