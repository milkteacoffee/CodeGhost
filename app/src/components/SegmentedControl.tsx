import { useId, useRef, type ReactNode } from 'react';
import './settings-foundation.css';

/** 两端共用的胶囊选择器；方向键、首尾键和焦点随选中项同步。 */
export function SegmentedControl<T extends string>({ label, value, options, onChange, disabled = false, className = '' }: {
  label: string; value: T; options: ReadonlyArray<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void; disabled?: boolean; className?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  return <div ref={ref} className={'cg-segments ' + className} role="group" aria-label={label}>
    {options.map((option, index) => <button key={option.value} id={`${id}-${index}`} type="button"
      aria-pressed={value === option.value} tabIndex={value === option.value ? 0 : -1} disabled={disabled}
      onClick={() => onChange(option.value)} onKeyDown={event => {
        const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!direction && event.key !== 'Home' && event.key !== 'End') { return; }
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : (index + direction + options.length) % options.length;
        onChange(options[next].value);
        ref.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
      }}>{option.label}</button>)}
  </div>;
}
