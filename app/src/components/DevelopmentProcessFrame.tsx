import { useRef, type HTMLAttributes, type ReactNode } from 'react';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { restoreDisclosureAnchor } from '../lib/disclosureViewport';
import './development-activity.css';

/** 双端共用过程层级与折叠入口；执行状态和数据仍由宿主提供。 */
export function DevelopmentProcessFrame({ open, onOpenChange, ended, phase, embedded = true, quiet, visible = true,
  statistics, elapsed, status, statusClassName = '', children }: {
  open: boolean; onOpenChange: (value: boolean) => void; ended: boolean; phase: string; embedded?: boolean;
  quiet?: boolean; visible?: boolean; statistics?: ReactNode; elapsed?: string; status?: string;
  statusClassName?: string; children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null), heading = useRef<HTMLButtonElement>(null);
  const close = () => { onOpenChange(false); restoreDisclosureAnchor(section.current, heading.current); };
  const waiting = !ended && ['thinking', 'waiting', 'attention'].includes(phase);
  const state = ended ? phase === 'done' ? 'complete' : 'attention' : waiting ? 'waiting' : 'running';
  return <section ref={section} className={`development-activity${embedded ? ' embedded' : ''}`} data-open={open}
    data-phase={phase} data-live={!ended} data-state={state} data-quiet={quiet} data-visible={visible} aria-label="本轮开发过程">
    <div className="development-heading">
      {!embedded && <img src="/icon-codeghost.svg" alt="" width="25" height="25" />}
      <Tooltip label={open ? '收起过程' : '查看过程'} description="查看本轮真实操作、文件和执行结果。" placement="top">
        <button ref={heading} type="button" className="development-process-toggle" aria-label={open ? '收起过程' : '查看过程'}
          aria-expanded={open} onClick={() => open ? close() : onOpenChange(true)}>
          <span className="development-live-mark" aria-hidden="true"><I name={ended ? state === 'complete' ? 'i-check' : 'i-info' : 'i-process'} size={14} /></span>
          <span className="development-title"><strong>{ended ? '执行记录' : '执行过程'}</strong></span>
          <span className="development-status-badges" aria-label="本轮操作统计">{statistics}</span>
          {elapsed && <span className="development-elapsed">{elapsed}</span>}
          <I name="i-chev-d" size={14} className="development-toggle-chevron" />
        </button>
      </Tooltip>
    </div>
    {open && <div className="development-process-body">{children}
      {!ended && status && <div className={'development-active-node ' + statusClassName} role="status" aria-live="polite">
        <span>{status}</span>
      </div>}
    </div>}
  </section>;
}

export { DevelopmentProcessFrame as TrajectoryList, DevelopmentProcessRow as TrajectoryItem };

/** 工具记录的行高、目标、状态和展开详情由双端共用。 */
export function DevelopmentProcessRow({ open, onOpenChange, command, label, icon, target, tail, children, metadata, summaryTitle }: {
  open: boolean; onOpenChange: (value: boolean) => void; command?: boolean; label: string; icon: ReactNode;
  target?: ReactNode; tail: ReactNode; children: ReactNode;
  metadata?: HTMLAttributes<HTMLLIElement> & { [key: `data-${string}`]: string | boolean | undefined }; summaryTitle?: string;
}) {
  const section = useRef<HTMLDetailsElement>(null), heading = useRef<HTMLElement>(null);
  return <li {...metadata} className="development-strip"><details ref={section}
    className={'activity-entry collapsible-details' + (command ? ' command-evidence' : '')} open={open}
    onToggle={event => { if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open); }}>
    <summary ref={heading}
      className="development-strip-main" title={summaryTitle}>
      <I name="i-chev-r" size={12} className="activity-entry-chevron" />{icon}
      <span className="development-strip-label">{label}</span>{target}<span className="development-strip-tail">{tail}</span>
    </summary>
    {open && <><div className="activity-entry-detail">{children}</div><button type="button" className="disclosure-collapse"
      onClick={() => { onOpenChange(false); restoreDisclosureAnchor(section.current, heading.current); }}>收起操作详情</button></>}
  </details></li>;
}
