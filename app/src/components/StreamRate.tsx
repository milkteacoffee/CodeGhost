import { memo, useSyncExternalStore } from 'react';
import type { createStreamRate } from '../api/streamRate';
import './stream-rate.css';

/** 只订阅本次运行的显示值，切换会话时不复用上一会话的采样。 */
export const StreamRate = memo(function StreamRate({ source }: { source: ReturnType<typeof createStreamRate> }) {
  const rate = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  if (rate === undefined) return null;
  return <span className="stream-rate" aria-live="off"
    title="按最近 3 秒收到的正文和思考摘要估算，不计入账单">
    约 {rate < 10 ? rate.toFixed(1) : Math.round(rate)} Token/s
  </span>;
});
