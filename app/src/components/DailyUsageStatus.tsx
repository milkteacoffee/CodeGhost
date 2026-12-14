import { useEffect, useState } from 'react';
import { subscribePersistence } from '../api/persistentKv';
import { readUsageLedger } from '../api/usageLedger';
import { dailyUsagePresentation } from '../api/dailyUsage';
import { Tooltip } from './Tooltip';

export function DailyUsageStatus({ onOpenUsage }: { onOpenUsage: () => void }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh(value => value + 1);
    const unsubscribe = subscribePersistence(update);
    const timer = setInterval(update, 60000);
    window.addEventListener('focus', update);
    return () => { unsubscribe(); clearInterval(timer); window.removeEventListener('focus', update); };
  }, []);
  let label: string, note = '', description: string;
  try {
    ({ label, note, description } = dailyUsagePresentation(readUsageLedger()));
  } catch {
    label = '今日花费不可用';
    description = '本机用量记录读取失败，原数据已保留。点击查看用量；不能将此状态当作零花费。';
  }
  return <Tooltip label="今日花费" description={description} placement="bottom">
    <button type="button" className="daily-usage-status" aria-label={`${label}${note ? `，${note}` : ''}，查看用量统计`}
      title={description} onClick={onOpenUsage}>
      <span>{label}</span>{note && <small>{note}</small>}
    </button>
  </Tooltip>;
}
