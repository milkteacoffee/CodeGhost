import { useEffect, useState } from 'react';
import { Clock3, Sparkles, X } from 'lucide-react';
import { MAX_WISH_MINUTES, MAX_WISH_TOKENS, validWishLimits, type WishLimits, type WishRun } from '../api/wish';
import { formatDuration, formatTokenCount } from '../lib/displayUnits';
import './wish-controls.css';

export function WishControls({ value, onChange, disabled }: {
  value: WishLimits; onChange: (value?: WishLimits) => void; disabled: boolean;
}) {
  const valid = validWishLimits(value);
  return <div className="cg-wish-controls" data-permission-tone="wish" role="group" aria-label="本次许愿">
    <div className="cg-wish-fields">
      <strong><Sparkles size={14} />期望目标</strong>
      <label><Clock3 size={13} />最多
        <input type="number" min={1} max={MAX_WISH_MINUTES} step={1} aria-label="开发时间上限（分钟）"
          disabled={disabled} value={value.minutes || ''} onChange={e => onChange({ ...value, minutes: Number(e.target.value) })} />分钟
      </label>
      <label>预算
        <input type="number" min={1} max={MAX_WISH_TOKENS} step={1} aria-label="Token 预算"
          disabled={disabled} value={value.tokens || ''} onChange={e => onChange({ ...value, tokens: Number(e.target.value) })} />Token
      </label>
      <button type="button" disabled={disabled} aria-label="退出许愿模式" onClick={() => onChange()}><X size={14} /></button>
    </div>
    {valid ? <small>仅本次自动执行，达标或触及任一上限即停。输入和输出都计入预算，缺少用量时按预留估算。</small>
      : <small role="alert">请填整数，时间为 1 至 {MAX_WISH_MINUTES} 分钟，预算为 1 至 {MAX_WISH_TOKENS.toLocaleString()} Token。</small>}
  </div>;
}

export function WishProgress({ run }: { run: WishRun }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) refresh(t => t + 1); }, 1000);
    return () => window.clearInterval(timer);
  }, [run]);
  const usage = run.usage();
  return <div className="cg-wish-progress" aria-label="许愿进度" data-permission-tone="wish">
    <strong><Sparkles size={14} />许愿中</strong>
    <span>剩余 {formatDuration(Math.max(0, run.durationMs - run.elapsedMs))}</span>
    <span>{usage.estimated && '约 '}{formatTokenCount(Math.max(0, usage.tokenLimit - usage.usedTokens))} / {formatTokenCount(usage.tokenLimit)} Token 可用</span>
  </div>;
}
