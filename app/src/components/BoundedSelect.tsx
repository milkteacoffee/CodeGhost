import {
  Children, Fragment, forwardRef, isValidElement, useCallback, useEffect, useId,
  useLayoutEffect, useMemo, useRef, useState,
  type ButtonHTMLAttributes, type KeyboardEvent, type OptionHTMLAttributes, type ReactNode,
} from 'react';
import { ChevronDown } from 'lucide-react';
import { getEffectiveCSSZoom } from '../lib/floatingGeometry';
import { shouldCloseSelectOnScroll } from '../lib/selectScroll';
import './BoundedSelect.css';

export interface BoundedSelectChangeEvent {
  target: { value: string };
}

export interface BoundedSelectProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'value' | 'defaultValue' | 'onChange'> {
  children: ReactNode;
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (event: BoundedSelectChangeEvent) => void;
  'data-help'?: string;
  renderOption?: (value: string, content: ReactNode) => ReactNode;
}

interface SelectOption {
  value: string;
  content: ReactNode;
  text: string;
  disabled: boolean;
  hidden: boolean;
  selected?: boolean;
}

function optionText(content: ReactNode): string {
  return Children.toArray(content).map(child => {
    if (typeof child === 'string' || typeof child === 'number') return String(child);
    return isValidElement<{ children?: ReactNode }>(child) ? optionText(child.props.children) : '';
  }).join('');
}

function collectOptions(children: ReactNode, disabled = false): SelectOption[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<OptionHTMLAttributes<HTMLOptionElement>>(child)) return [];
    if (child.type === Fragment || child.type === 'optgroup') {
      return collectOptions(child.props.children, disabled || Boolean(child.props.disabled));
    }
    if (child.type !== 'option') return [];
    const text = optionText(child.props.children).replace(/\s+/g, ' ').trim();
    return [{
      value: String(child.props.value ?? text),
      content: child.props.label ?? child.props.children,
      text: child.props.label ?? text,
      disabled: disabled || Boolean(child.props.disabled),
      hidden: Boolean(child.props.hidden),
      selected: child.props.selected,
    }];
  });
}

export const BoundedSelect = forwardRef<HTMLButtonElement, BoundedSelectProps>(function BoundedSelect({
  children, value, defaultValue, onChange, disabled, className = '', onClick, onKeyDown, onBlur, renderOption, ...props
}, forwardedRef) {
  const generatedId = useId();
  const listId = `${generatedId}-list`;
  const options = useMemo(() => collectOptions(children), [children]);
  const [localValue, setLocalValue] = useState(() => String(defaultValue
    ?? options.find(option => option.selected)?.value
    ?? options.find(option => !option.disabled && !option.hidden)?.value ?? ''));
  const currentValue = String(value ?? localValue);
  const selectedIndex = options.findIndex(option => option.value === currentValue);
  const displayedIndex = selectedIndex >= 0 ? selectedIndex : options.findIndex(option => !option.disabled && !option.hidden);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef({ text: '', at: 0 });
  const expanded = open && !disabled;
  const enabled = options.map((option, index) => !option.disabled && !option.hidden ? index : -1).filter(index => index >= 0);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    searchRef.current = { text: '', at: 0 };
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const show = (edge?: 'first' | 'last') => {
    if (disabled) return;
    setActiveIndex(edge === 'first' ? enabled[0] ?? -1 : edge === 'last' ? enabled.at(-1) ?? -1
      : enabled.includes(displayedIndex) ? displayedIndex : enabled[0] ?? -1);
    setOpen(true);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (!option || option.disabled || option.hidden || disabled) return;
    close(true);
    if (value === undefined) setLocalValue(option.value);
    if (option.value !== currentValue) onChange?.({ target: { value: option.value } });
  };

  const positionList = useCallback(() => {
    const trigger = triggerRef.current;
    const list = listRef.current;
    if (!trigger || !list) return;
    const scale = getEffectiveCSSZoom(list);
    const viewport = window.visualViewport;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const gap = Math.min(8, width / 4, height / 4);
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < y || rect.top > y + height || rect.right < x || rect.left > x + width) {
      close();
      return;
    }
    const maxWidth = Math.max(0, width - gap * 2);
    const maxHeight = Math.max(0, Math.min(264, height - gap * 2));
    list.style.width = `${Math.min(Math.max(rect.width, 240), maxWidth) / scale}px`;
    list.style.maxWidth = `${maxWidth / scale}px`;
    list.style.maxHeight = `${maxHeight / scale}px`;
    const needed = Math.min((list.scrollHeight + 2) * scale, maxHeight);
    const below = Math.max(0, y + height - rect.bottom - gap - 4);
    const above = Math.max(0, rect.top - y - gap - 4);
    const upward = below < needed && above > below;
    list.style.maxHeight = `${Math.min(maxHeight, upward ? above : below) / scale}px`;
    const bounds = list.getBoundingClientRect();
    list.style.left = `${Math.max(x + gap, Math.min(rect.left, x + width - bounds.width - gap)) / scale}px`;
    list.style.top = `${Math.max(y + gap, Math.min(upward ? rect.top - bounds.height - 4 : rect.bottom + 4,
      y + height - bounds.height - gap)) / scale}px`;
    list.style.visibility = 'visible';
  }, [close]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const list = listRef.current;
    if (!list) return;
    // 顶层 popover 保留原 DOM 归属；旧 WebView 移除属性，使用普通 fixed 列表。
    let promoted = false;
    if (typeof list.showPopover === 'function' && typeof list.hidePopover === 'function') {
      try { list.showPopover(); promoted = true; }
      catch { list.removeAttribute('popover'); }
    } else list.removeAttribute('popover');
    positionList();
    return () => {
      if (!promoted || typeof list.hidePopover !== 'function') return;
      try { if (list.matches(':popover-open')) list.hidePopover(); } catch { /* 节点卸载后可能已离开 top layer。 */ }
    };
  }, [expanded, positionList]);

  useLayoutEffect(() => {
    if (!expanded) return;
    positionList();
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    if (list && active) {
      const scale = getEffectiveCSSZoom(list);
      const bounds = list.getBoundingClientRect();
      const row = active.getBoundingClientRect();
      const top = bounds.top + list.clientTop * scale;
      const bottom = top + list.clientHeight * scale;
      if (row.top < top) list.scrollTop -= (top - row.top) / scale;
      else if (row.bottom > bottom) list.scrollTop += (row.bottom - bottom) / scale;
    }
  }, [expanded, activeIndex, options, positionList]);

  useEffect(() => { if (disabled) close(); }, [disabled, close]);

  useEffect(() => {
    if (!expanded) return;
    const contains = (target: EventTarget | null) => target instanceof Node
      && (triggerRef.current?.contains(target) || listRef.current?.contains(target));
    const outside = (event: Event) => { if (!contains(event.target)) close(); };
    const scroll = (event: Event) => {
      if (shouldCloseSelectOnScroll(event.target, triggerRef.current, listRef.current)) { close(); }
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !contains(event.target)) return;
      // 弹窗在 document 捕获阶段关闭；window 捕获阶段先消费列表的 Escape。
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    };
    const blur = () => close();
    const observer = new ResizeObserver(positionList);
    if (triggerRef.current) observer.observe(triggerRef.current);
    if (listRef.current) observer.observe(listRef.current);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', positionList);
    window.addEventListener('blur', blur);
    window.visualViewport?.addEventListener('resize', positionList);
    window.visualViewport?.addEventListener('scroll', positionList);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', positionList);
      window.removeEventListener('blur', blur);
      window.visualViewport?.removeEventListener('resize', positionList);
      window.visualViewport?.removeEventListener('scroll', positionList);
    };
  }, [expanded, close, positionList]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Tab') { close(); return; }
    if (event.key === 'Escape' && expanded) {
      event.preventDefault(); event.stopPropagation(); close(true); return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!expanded) show(event.key === 'ArrowUp' && displayedIndex < 0 ? 'last' : undefined);
      else {
        const at = enabled.indexOf(activeIndex);
        const next = at < 0 ? (event.key === 'ArrowDown' ? 0 : enabled.length - 1)
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        setActiveIndex(enabled[next] ?? -1);
      }
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); show(event.key === 'Home' ? 'first' : 'last'); return;
    }
    if (event.key === 'Enter' || (event.key === ' ' && (!searchRef.current.text || Date.now() - searchRef.current.at > 700))) {
      event.preventDefault();
      if (expanded) choose(activeIndex); else show();
      return;
    }
    if (event.key.length !== 1) return;
    event.preventDefault();
    const now = Date.now();
    const previous = now - searchRef.current.at < 700 ? searchRef.current.text : '';
    const text = previous + event.key.toLocaleLowerCase();
    searchRef.current = { text, at: now };
    const query = [...text].every(char => char === text[0]) ? text[0] : text;
    const start = expanded ? activeIndex : displayedIndex;
    const order = [...enabled.filter(index => index > start), ...enabled.filter(index => index <= start)];
    if (query.length > 1 && enabled.includes(start)) { order.splice(order.indexOf(start), 1); order.unshift(start); }
    const found = order.find(index => options[index].text.toLocaleLowerCase().startsWith(query));
    if (found !== undefined) { setActiveIndex(found); setOpen(true); }
  };

  return <>
    <button
      {...props}
      type="button"
      ref={node => {
        triggerRef.current = node;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      }}
      className={`bounded-select ${className}`}
      disabled={disabled}
      role="combobox"
      aria-haspopup="listbox"
      aria-expanded={expanded}
      aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded && enabled.includes(activeIndex) ? `${listId}-${activeIndex}` : undefined}
      onClick={event => { onClick?.(event); if (!event.defaultPrevented) { if (expanded) close(true); else show(); } }}
      onKeyDown={handleKeyDown}
      onBlur={event => {
        onBlur?.(event);
        if (!listRef.current?.contains(event.relatedTarget as Node | null)) close();
      }}
    >
      <span className="bounded-select-value">{options[displayedIndex]
        ? renderOption?.(options[displayedIndex].value, options[displayedIndex].content) ?? options[displayedIndex].content : '\u00a0'}</span>
      <span className="bounded-select-chevron" aria-hidden="true"><ChevronDown size={14} strokeWidth={1.5} /></span>
    </button>
    {expanded && <div
      ref={listRef}
      id={listId}
      className="bounded-select-list"
      popover="manual"
      role="listbox"
      aria-label={props['aria-label']}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : props.id)}
      style={{ visibility: 'hidden' }}
      onPointerDown={event => event.preventDefault()}
      onClick={event => { event.preventDefault(); event.stopPropagation(); }}
    >
      {options.map((option, index) => <div
        key={index}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === displayedIndex}
        aria-disabled={option.disabled || undefined}
        hidden={option.hidden}
        data-option-index={index}
        data-active={index === activeIndex}
        className="bounded-select-option"
        onPointerMove={() => { if (!option.disabled) setActiveIndex(index); }}
        onClick={() => choose(index)}
      >{renderOption?.(option.value, option.content) ?? option.content}</div>)}
    </div>}
  </>;
});
