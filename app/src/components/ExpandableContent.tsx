import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import './expandable-content.css';

/** 保留完整 DOM 和复制内容；底部收起后将视口送回这段内容，不跳到对话末尾。 */
export function ExpandableContent({ children, collapsible, code = false, summary }: {
  children: ReactNode; collapsible: boolean; code?: boolean; summary?: string;
}) {
  const [open, setOpen] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = body.current;
    if (!content || !collapsible) return;
    const measure = () => element.current?.style.setProperty('--expanded-height', content.scrollHeight + 'px');
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(content.firstElementChild!);
    return () => observer.disconnect();
  }, [collapsible]);
  const id = useId();
  const collapse = () => {
    const top = element.current?.getBoundingClientRect().top ?? 0;
    setOpen(false);
    if (top < 0) requestAnimationFrame(() => element.current?.scrollIntoView({ block: 'start', behavior: 'instant' }));
  };
  return <div ref={element} className={`expandable-content${code ? ' expandable-code' : ''}`} data-collapsed={collapsible && !open}>
    <div ref={body} id={id} className="expandable-body" {...(collapsible && !open ? { inert: true } : {})}><div>{children}</div></div>
    {collapsible && <button type="button" className="expandable-toggle" aria-controls={id} aria-expanded={open}
      onClick={open ? collapse : () => setOpen(true)}>{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}{open ? '收起' : summary ? `展开全文（${summary}）` : '展开全部'}</button>}
  </div>;
}
