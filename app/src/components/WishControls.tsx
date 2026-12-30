import { useEffect, useState } from 'react';
import { Clock3, Sparkles, X } from 'lucide-react';
import {
  MAX_WISH_HOURS, MAX_WISH_MINUTES, MAX_WISH_TOKENS, validWishMinutes, validWishTokens,
  formatWishDuration, wishMinutesFromInput, wishTimeInput, type WishLimits, type WishRun, type WishTimeUnit,
} from '../api/wish';
import { formatTokenCount } from '../lib/displayUnits';
import './wish-controls.css';

export function WishControls({ value, onChange, disabled }: {
  value: WishLimits; onChange: (value?: WishLimits) => void; disabled: boolean;
}) {
  const [draft, setDraft] = useState(() => wishTimeInput(value.minutes));
  const time = draft.minutes === value.minutes ? draft : wishTimeInput(value.minutes);
  const hours = time.unit === 'hours';
  const validTime = validWishMinutes(value.minutes);
  const validBudget = validWishTokens(value.tokens);
  const changeTime = (text: string, unit: WishTimeUnit = time.unit) => {
    const minutes = wishMinutesFromInput(text, unit);
    setDraft({ minutes, unit, text });
    onChange({ ...value, minutes });
  };
  const switchUnit = (unit: WishTimeUnit) => {
    if (validTime) setDraft(wishTimeInput(value.minutes, unit));
    else changeTime(time.text, unit);
  };
  return <div className="cg-wish-controls" data-permission-tone="wish" role="group" aria-label="本次许愿">
    <div className="cg-wish-fields">
      <strong><Sparkles size={14} />期望目标</strong>
      <div className="cg-wish-time"><Clock3 size={13} />最多
        <input type="number" min={hours ? 1 / 60 : 1} max={hours ? MAX_WISH_HOURS : MAX_WISH_MINUTES}
          step={hours ? 'any' : 1} aria-label={hours ? '开发时间上限（小时）' : '开发时间上限（分钟）'}
          aria-invalid={!validTime} disabled={disabled} value={time.text} onChange={e => changeTime(e.target.value)} />
        <select aria-label="开发时间单位" value={time.unit} disabled={disabled}
          onChange={e => switchUnit(e.target.value === 'hours' ? 'hours' : 'minutes')}>
          <option value="hours">小时</option>
          <option value="minutes">分钟</option>
        </select>
      </div>
      <label>预算
        <input type="number" min={1} max={MAX_WISH_TOKENS} step={1} aria-label="Token 预算"
          aria-invalid={!validBudget} disabled={disabled} value={value.tokens || ''} onChange={e => onChange({ ...value, tokens: Number(e.target.value) })} />Token
      </label>
      <button type="button" disabled={disabled} aria-label="退出许愿模式" onClick={() => onChange()}><X size={14} /></button>
    </div>
    {!validTime ? <small role="alert">{hours
      ? `请输入能折合整分钟的小时数，如 0.5 或 1.25，最多 ${MAX_WISH_HOURS} 小时。`
      : `请输入 1 至 ${MAX_WISH_MINUTES} 的整分钟数。`}</small>
      : !validBudget ? <small role="alert">预算须为 1 至 {MAX_WISH_TOKENS.toLocaleString()} 的整数。</small>
      : <small>达标或任一上限用尽即停。预算含输入和输出，缺少用量时按预留估算。</small>}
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
    <span>剩余 {formatWishDuration(Math.max(0, run.durationMs - run.elapsedMs))}</span>
    <span>{usage.estimated && '约 '}{formatTokenCount(Math.max(0, usage.tokenLimit - usage.usedTokens))} / {formatTokenCount(usage.tokenLimit)} Token 可用</span>
  </div>;
}
