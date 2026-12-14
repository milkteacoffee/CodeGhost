import { useEffect, useState } from 'react';
import { retryWaitSeconds, type RetryWaitEvent } from '../api/retryWait';
import { Tooltip } from './Tooltip';
import './failure-notice.css';

/** This timer only renders live request state; the request layer owns retry and cancellation. */
export function RetryWaitNotice({ waits, onStop }: { waits: readonly RetryWaitEvent[]; onStop: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waits.length) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [waits]);
  if (!waits.length) return null;
  return <div className="card retry-wait-notice" role="status" aria-live="polite">
    <p>{waits.some(wait => wait.source === 'history-replay') ? '正在兼容旧工具记录，保留结果后续接一次。' : waits.every(wait => wait.source === 'read-stage-recovery') ? '读取阶段连接中断，保留已读结果，准备续跑一次。' : waits.some(wait => wait.source === 'reconnect') ? '连接中断，正在自动重连。' : '请求限流，稍后自动重试。'}</p>
    {waits.map(wait => {
      const seconds = retryWaitSeconds(wait.retryAt, now);
      return <p key={wait.id} className="retry-wait-countdown" data-retry-wait={wait.id}>
        {wait.source === 'history-replay' ? '仅将旧工具结果作为历史记录发送，不会重新执行' : wait.source === 'read-stage-recovery' ? '不会执行中断响应中的工具，也不会重放已执行操作'
          : seconds > 0 ? `${seconds} 秒后自动重试本次请求` : '等待结束，正在准备重试本次请求'}
        <span> · {wait.source === 'read-stage-recovery' || wait.source === 'history-replay' ? '仍受原任务预算与审批限制'
          : wait.source === 'retry-after' ? '按厂商返回的等待时间' : '按本次请求的退避时间'}</span>
      </p>;
    })}
    <Tooltip label="停止等待" description="停止当前任务和等待中的请求，保留已经产生的修改与执行记录。">
      <button type="button" className="btn" onClick={onStop}>停止等待</button>
    </Tooltip>
  </div>;
}
