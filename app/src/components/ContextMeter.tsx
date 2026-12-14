import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { contextUsageTotal, sessionContextUsage, type ContextUsage } from '../api/contextUsage';
import type { Message, MessageUsage, SessionMemory } from '../data/types';
import { ContextPopover } from './ContextPopover';
import { useBoundedMenu } from './useBoundedMenu';
import { ComposerContextGauge } from './ComposerContextGauge';
import { composerContextView } from '../lib/composerContext';
import './context-meter.css';

const TOKEN_FORMATTER = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 });

/** 仅生成显示数据；未知占用不冒充零，超过窗口时圆环封顶但保留真实数值。 */
export function contextMeterView(total: number | undefined, limit: number) {
  const view = composerContextView(total, limit);
  return { ...view,
    label: view.percent !== undefined ? `上下文用量约 ${TOKEN_FORMATTER.format(total!)} / ${TOKEN_FORMATTER.format(limit)} · 已使用 ${Math.round(total! / limit * 100)}%（系统将按需自动无感压缩）`
      : '上下文用量暂不可用；系统将按需自动整理' };
}

/** 输入栏只展示小环；复用内存中的会话计量，不额外读取存储或发起模型请求。 */
export const ContextMeter = memo(function ContextMeter({ usage, messages, memory, active, startedAt, streamText, limit, cacheUsage, onCompact, compactReason }: {
  usage?: ContextUsage; messages: Message[]; memory?: SessionMemory; limit: number;
  active?: boolean; startedAt?: string; streamText?: string;
  cacheUsage?: MessageUsage; onCompact?: () => void; compactReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  const cancelTimer = () => { if (timer.current !== undefined) { clearTimeout(timer.current); timer.current = undefined; } };
  const close = () => { cancelTimer(); setOpen(false); setPinned(false); };
  const schedule = (visible: boolean) => { cancelTimer(); timer.current = setTimeout(() => setOpen(visible), 180); };
  useBoundedMenu(panel, { anchorRef: anchor, side: 'top', align: 'end', gap: 12, onDismiss: close });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { close(); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [open]);
  useEffect(() => () => cancelTimer(), []);
  const snapshot = useMemo(() => sessionContextUsage(usage, { messages, memory }, { active: Boolean(active), startedAt, streamText }),
    [usage, messages, memory, active, startedAt, streamText]);
  const view = contextMeterView(snapshot ? contextUsageTotal(snapshot) : undefined, limit);
  const compact = () => { if (!compactReason && onCompact) { close(); onCompact(); } };
  return <div className="context-meter-host" onMouseEnter={() => { if (open) cancelTimer(); else schedule(true); }}
    onMouseLeave={() => { if (!pinned) schedule(false); }}>
    <button ref={node => { trigger.current = node; anchor.current = node?.closest<HTMLElement>('.composer-box') ?? node; }}
      type="button" className="context-meter inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
      aria-label="上下文用量" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      data-level={view.level} onClick={event => { if (event.detail < 2) { if (open && pinned) close(); else { cancelTimer(); setOpen(true); setPinned(true); } } }}
      onDoubleClick={compact} onKeyDown={event => { if (event.key === 'Escape') close(); }}>
      <ComposerContextGauge percent={view.percent} label={view.label} />
    </button>
    {open && <div ref={panel} id={id} role="dialog" aria-modal="false" aria-labelledby="context-popover-title"
      className="context-popover w-72 rounded-xl p-4 shadow-2xl" data-level={view.level}
      onMouseEnter={cancelTimer} onBlur={event => {
        if (!pinned && !event.currentTarget.contains(event.relatedTarget as Node | null)) close();
      }}>
      <ContextPopover snapshot={snapshot} total={snapshot ? contextUsageTotal(snapshot) : undefined} limit={limit}
        cacheUsage={cacheUsage} onCompact={compact} compactReason={compactReason} />
    </div>}
  </div>;
});
