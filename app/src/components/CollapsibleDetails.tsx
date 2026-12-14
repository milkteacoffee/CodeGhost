import { useRef, useState, type ReactNode } from 'react';
import { ChevronUp } from 'lucide-react';
import './collapsible-details.css';
import { restoreDisclosureAnchor } from '../lib/disclosureViewport';

/** 统一长详情：顶部入口随内容停靠，底部可直接收起，默认按需挂载。 */
export function CollapsibleDetails({ summary, children, className = '', bodyClassName, open: controlled,
  defaultOpen = false, onOpenChange, collapseLabel = '收起详情', label }: {
  summary: ReactNode; children: ReactNode | (() => ReactNode); className?: string; bodyClassName?: string;
  open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; collapseLabel?: string; label?: string;
}) {
  const [choice, setChoice] = useState(defaultOpen);
  const section = useRef<HTMLDetailsElement>(null), heading = useRef<HTMLElement>(null);
  const open = controlled ?? choice;
  const update = (next: boolean) => { setChoice(next); onOpenChange?.(next); };
  return <details ref={section} className={`collapsible-details ${className}`} aria-label={label} open={open}
    onToggle={event => { if (event.currentTarget.open !== open) update(event.currentTarget.open); }}>
    <summary ref={heading}>{summary}</summary>
    {open && <><div className={bodyClassName}>{typeof children === 'function' ? children() : children}</div>
      <button type="button" className="disclosure-collapse" onClick={() => {
        update(false); restoreDisclosureAnchor(section.current, heading.current);
      }}><ChevronUp size={13} aria-hidden="true" />{collapseLabel}</button>
    </>}
  </details>;
}
