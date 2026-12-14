import './context-meter.css';

/** 圆环外观共用，宿主继续管理自己的上下文读取、引用和整理行为。 */
export function ComposerContextGauge({ percent, label }: { percent?: number; label: string }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" role="progressbar" aria-label="上下文占用"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={label}>
    <circle className="context-meter-track" cx="10" cy="10" r="7" strokeWidth="2" />
    <circle className="context-meter-fill" cx="10" cy="10" r="7" strokeWidth="2" pathLength="100"
      strokeDasharray={`${percent ?? 0} 100`} strokeLinecap="round" transform="rotate(-90 10 10)" />
  </svg>;
}
