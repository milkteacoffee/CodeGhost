import {
  cloneElement,
  forwardRef,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { getEffectiveCSSZoom } from '../lib/floatingGeometry';
import { I } from './Icons';
import './tooltip.css';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface TooltipProps {
  label: string;
  description?: ReactNode;
  shortcut?: string;
  status?: 'ready' | 'disabled' | 'beta' | 'warning';
  placement?: TooltipPlacement;
  delay?: number;
  suppressed?: boolean;
  children: ReactElement<Record<string, unknown>>;
}

export interface TooltipPosition {
  left: number;
  top: number;
  placement: TooltipPlacement;
  arrow: number;
}

const VIEWPORT_GAP = 10;
const TRIGGER_GAP = 9;

// 显式按钮提示与字段帮助共享一个所有者，焦点和鼠标交错时也只显示一张气泡。
let activeDismiss: (() => void) | null = null;
const dismissActive = () => activeDismiss?.();
const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismissActive(); };
export function releaseTooltip(dismiss: () => void) {
  if (activeDismiss !== dismiss) return;
  activeDismiss = null;
  document.removeEventListener('keydown', dismissOnEscape, true);
  window.removeEventListener('blur', dismissActive);
}
export function claimTooltip(dismiss: () => void) {
  if (activeDismiss !== dismiss) activeDismiss?.();
  activeDismiss = dismiss;
  document.addEventListener('keydown', dismissOnEscape, true);
  window.addEventListener('blur', dismissActive);
}

function mergeHandlers<E>(first: ((event: E) => void) | undefined, second: (event: E) => void) {
  return (event: E) => {
    first?.(event);
    second(event);
  };
}

export function calculatePosition(trigger: DOMRect, tooltip: DOMRect, preferred: TooltipPlacement): TooltipPosition {
  const space = {
    top: trigger.top,
    bottom: window.innerHeight - trigger.bottom,
    left: trigger.left,
    right: window.innerWidth - trigger.right,
  };
  const need = {
    top: tooltip.height + TRIGGER_GAP + VIEWPORT_GAP,
    bottom: tooltip.height + TRIGGER_GAP + VIEWPORT_GAP,
    left: tooltip.width + TRIGGER_GAP + VIEWPORT_GAP,
    right: tooltip.width + TRIGGER_GAP + VIEWPORT_GAP,
  };

  const fallbacks: TooltipPlacement[] = preferred === 'top'
    ? ['top', 'bottom', 'right', 'left']
    : preferred === 'bottom'
      ? ['bottom', 'top', 'right', 'left']
      : preferred === 'left'
        ? ['left', 'right', 'bottom', 'top']
        : ['right', 'left', 'bottom', 'top'];
  const placement = fallbacks.find((item) => space[item] >= need[item])
    ?? fallbacks.reduce((best, item) => (space[item] > space[best] ? item : best), fallbacks[0]);

  let left = trigger.left + trigger.width / 2 - tooltip.width / 2;
  let top = trigger.top - tooltip.height - TRIGGER_GAP;

  if (placement === 'bottom') top = trigger.bottom + TRIGGER_GAP;
  if (placement === 'left') {
    left = trigger.left - tooltip.width - TRIGGER_GAP;
    top = trigger.top + trigger.height / 2 - tooltip.height / 2;
  }
  if (placement === 'right') {
    left = trigger.right + TRIGGER_GAP;
    top = trigger.top + trigger.height / 2 - tooltip.height / 2;
  }

  left = Math.max(VIEWPORT_GAP, Math.min(left, window.innerWidth - tooltip.width - VIEWPORT_GAP));
  top = Math.max(VIEWPORT_GAP, Math.min(top, window.innerHeight - tooltip.height - VIEWPORT_GAP));

  const arrow = placement === 'top' || placement === 'bottom'
    ? Math.max(14, Math.min(trigger.left + trigger.width / 2 - left, tooltip.width - 14))
    : Math.max(12, Math.min(trigger.top + trigger.height / 2 - top, tooltip.height - 12));

  return { left, top, placement, arrow };
}

interface TooltipBubbleProps extends Pick<TooltipProps, 'label' | 'description' | 'shortcut' | 'status'> {
  id: string;
  position: TooltipPosition | null;
}

export const TooltipBubble = forwardRef<HTMLDivElement, TooltipBubbleProps>(function TooltipBubble({
  id, label, description, shortcut, status = 'ready', position,
}, ref) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const setBubbleRef = useCallback((node: HTMLDivElement | null) => {
    bubbleRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  }, [ref]);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!bubble || typeof bubble.showPopover !== 'function' || typeof bubble.hidePopover !== 'function') return;
    bubble.setAttribute('popover', 'manual');
    try { bubble.showPopover(); }
    catch { bubble.removeAttribute('popover'); return; }
    return () => {
      try {
        if (typeof bubble.hidePopover === 'function' && bubble.matches(':popover-open')) bubble.hidePopover();
      } catch { /* 节点卸载后可能已离开 top layer。 */ }
      finally { bubble.removeAttribute('popover'); }
    };
  }, []);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!bubble) return;
    // calculatePosition 保持视觉坐标语义，只在写入 CSS 时换算（含箭头）。
    const scale = getEffectiveCSSZoom(bubble);
    bubble.style.setProperty('--tooltip-max-width', `${Math.max(0, Math.min(360, (window.innerWidth - VIEWPORT_GAP * 2) / scale))}px`);
    const style = getComputedStyle(bubble);
    const verticalInsets = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
      .reduce((total, value) => total + parseFloat(value), 0);
    bubble.style.setProperty('--tooltip-content-max-height', `${Math.max(0, (window.innerHeight - VIEWPORT_GAP * 2) / scale - verticalInsets)}px`);
    bubble.style.left = `${(position?.left ?? 0) / scale}px`;
    bubble.style.top = `${(position?.top ?? 0) / scale}px`;
    bubble.style.setProperty('--tooltip-arrow', `${(position?.arrow ?? 20) / scale}px`);
  });

  return (
    <div
      ref={setBubbleRef}
      id={id}
      role="tooltip"
      className={`cg-tooltip cg-tooltip-${position?.placement ?? 'top'}`}
      data-status={status}
      style={{
        visibility: position ? undefined : 'hidden',
        overflowWrap: 'anywhere',
      }}
    >
      <div style={{ maxHeight: 'var(--tooltip-content-max-height, calc(100vh - 42px))', overflow: 'hidden' }}>
        <div className="cg-tooltip-head">
          <span className="cg-tooltip-title">{label}</span>
          {shortcut && <kbd>{shortcut}</kbd>}
        </div>
        {description && <div className="cg-tooltip-desc">{description}</div>}
        {status !== 'ready' && (
          <div className={`cg-tooltip-status status-${status}`}>
            {status === 'disabled' ? '暂未开放' : status === 'beta' ? '测试功能' : '使用前请确认'}
          </div>
        )}
      </div>
    </div>
  );
});

export function Tooltip({
  label,
  description,
  shortcut,
  status = 'ready',
  placement = 'top',
  delay = 200,
  suppressed = false,
  children,
}: TooltipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const disabledChild = isValidElement(children) && children.props.disabled === true;
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    releaseTooltip(hide);
    setPosition(null);
    setOpen(false);
  }, [clearTimer]);

  const show = useCallback((instant = false) => {
    clearTimer();
    if (suppressed) return;
    claimTooltip(hide);
    timerRef.current = window.setTimeout(() => setOpen(true), instant ? 0 : delay);
  }, [clearTimer, delay, hide, suppressed]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current || !tooltipRef.current) return;
    setPosition(calculatePosition(
      triggerRef.current.getBoundingClientRect(),
      tooltipRef.current.getBoundingClientRect(),
      placement,
    ));
  }, [placement]);

  // 禁用按钮会切换到代理节点，浏览器不保证对被替换节点派发 blur/mouseleave。
  useEffect(() => { hide(); }, [disabledChild, hide]);
  useEffect(() => { if (suppressed) hide(); }, [suppressed, hide]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    const bubble = tooltipRef.current;
    const observer = new ResizeObserver(updatePosition);
    if (bubble) {
      observer.observe(bubble);
      bubble.addEventListener('animationend', updatePosition);
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('pointerdown', hide, true);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      bubble?.removeEventListener('animationend', updatePosition);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('pointerdown', hide, true);
    };
  }, [open, updatePosition, hide]);

  useEffect(() => () => { clearTimer(); releaseTooltip(hide); }, [clearTimer, hide]);

  if (!isValidElement(children)) return null;
  const childProps = children.props as Record<string, unknown>;
  // 链接由可见内容命名，不能把所有链接都改成通用的“打开链接”。
  const ariaLabel = typeof childProps['aria-label'] === 'string' ? childProps['aria-label'] : children.type === 'a' ? undefined : label;
  const existingDescribedBy = typeof childProps['aria-describedby'] === 'string' ? childProps['aria-describedby'] : '';
  const setTriggerRef = (node: HTMLElement | null) => {
    triggerRef.current = node;
    const originalRef = childProps.ref;
    if (typeof originalRef === 'function') originalRef(node);
    else if (originalRef && typeof originalRef === 'object' && 'current' in originalRef) {
      (originalRef as { current: HTMLElement | null }).current = node;
    }
  };
  const interactionProps = {
    'data-cg-tooltip': 'true',
    'aria-label': ariaLabel,
    'aria-describedby': [existingDescribedBy, open ? id : ''].filter(Boolean).join(' ') || undefined,
    onMouseEnter: mergeHandlers(childProps.onMouseEnter as ((event: ReactMouseEvent<HTMLElement>) => void) | undefined, () => show()),
    onMouseLeave: mergeHandlers(childProps.onMouseLeave as ((event: ReactMouseEvent<HTMLElement>) => void) | undefined, hide),
    onFocus: mergeHandlers(childProps.onFocus as ((event: FocusEvent<HTMLElement>) => void) | undefined, event => {
      if (!event.currentTarget.hasAttribute('data-dialog-initial')) show(true);
    }),
    onBlur: mergeHandlers(childProps.onBlur as ((event: FocusEvent<HTMLElement>) => void) | undefined, hide),
    onClick: mergeHandlers((disabledChild ? undefined : childProps.onClick) as
      ((event: ReactMouseEvent<HTMLElement>) => void) | undefined, hide),
    onKeyDown: mergeHandlers((disabledChild ? undefined : childProps.onKeyDown) as
      ((event: ReactKeyboardEvent<HTMLElement>) => void) | undefined,
      event => { if (event.key === 'Escape') { hide(); } }),
  };
  const child = cloneElement(children, {
    title: undefined,
    'data-cg-tooltip': 'true',
    ...(disabledChild ? {} : {
      ref: (node: HTMLElement | null) => {
        setTriggerRef(node);
      },
      ...interactionProps,
    }),
  } as Record<string, unknown>);
  const trigger = disabledChild ? (
    <span
      ref={setTriggerRef}
      className="tooltip-disabled-trigger"
      tabIndex={0}
      {...interactionProps}
    >
      {child}
    </span>
  ) : child;

  return (
    <>
      {trigger}
      {open && createPortal(
        <TooltipBubble
          ref={tooltipRef}
          id={id}
          label={label}
          description={description}
          shortcut={shortcut}
          status={status}
          position={position}
        />,
        document.getElementById('app') ?? document.body,
      )}
    </>
  );
}

export function TipText({
  label,
  description,
  shortcut,
  placement,
  children,
}: Omit<TooltipProps, 'children'> & { children: ReactNode }) {
  return (
    <Tooltip label={label} description={description} shortcut={shortcut} placement={placement}>
      <span className="tooltip-inline" tabIndex={0}><span>{children}</span><I name="i-info" size={14} className="help-icon" /></span>
    </Tooltip>
  );
}

/** 设置项标签：把说明文字收进悬浮气泡，保持行内只留标题 */
export function SettingTip({
  label,
  description,
  shortcut,
  placement = 'right',
  children,
}: Omit<TooltipProps, 'children'> & { children: ReactNode }) {
  return (
    <Tooltip label={label} description={description} shortcut={shortcut} placement={placement}>
      <div className="setting-tip-trigger" tabIndex={0}><div className="setting-tip-label">{children}</div><I name="i-info" size={14} className="help-icon" /></div>
    </Tooltip>
  );
}
