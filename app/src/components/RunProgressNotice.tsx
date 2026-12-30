import { useEffect, useState } from 'react';
import type { RunActivity } from '../api/agentActivity';
import { runProgressLabel } from '../api/runProgress';
import { formatDuration } from '../lib/displayUnits';
import './run-progress.css';

export function RunProgressNotice({ activity }: { activity?: RunActivity }) {
  const [now, setNow] = useState(Date.now);
  const updatedAt = activity?.updatedAt;
  useEffect(() => {
    let timer: number | undefined;
    const update = () => setNow(Date.now());
    const sync = () => {
      window.clearInterval(timer);
      if (!document.hidden) {
        update();
        timer = window.setInterval(update, 1000);
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [updatedAt]);
  const seconds = updatedAt ? Math.max(0, Math.floor((now - updatedAt) / 1000)) : 0;
  const duration = activity?.longDevelopment;
  return <div className="run-progress-notice" data-phase={activity?.phase || 'preparing'}>
    <span className="run-progress-dot" aria-hidden="true" />
    <span role="status" aria-live="polite">{runProgressLabel(activity)}</span>
    {duration && activity
      ? <small aria-label="持续开发进度">已运行 {formatDuration(Math.max(0, now - activity.startedAt))} · {duration.wish ? '时限' : '目标'} {formatDuration(duration.targetMs)}</small>
      : seconds >= 3 && <small aria-label="距最近执行事件">{seconds} 秒</small>}
  </div>;
}
