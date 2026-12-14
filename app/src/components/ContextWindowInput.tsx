import * as Popover from '@radix-ui/react-popover';
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import './context-window-input.css';
import { parseContextTokens } from '../api/modelFormValidation';
export { parseContextTokens } from '../api/modelFormValidation';

const presets = [['8K', 8000], ['32K', 32000], ['128K', 128000], ['1M', 1000000]] as const;

export function ContextWindowInput({ value, effectiveTokens, onChange, label, id, maximum = Number.MAX_SAFE_INTEGER }: {
  value?: number; effectiveTokens?: number; onChange: (value?: number) => void; label: string; id?: string; maximum?: number;
}) {
  const [text, setText] = useState(String(value ?? effectiveTokens ?? ''));
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [container, setContainer] = useState<HTMLElement>();
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node) setContainer(node.closest<HTMLElement>('[role="dialog"]')
      ?? node.closest<HTMLElement>('.settings-workspace') ?? document.getElementById('app') ?? undefined);
  }, []);
  useEffect(() => { setText(String(value ?? effectiveTokens ?? '')); setInvalid(false); }, [value, effectiveTokens]);
  function change(raw: string) {
    setText(raw);
    const tokens = parseContextTokens(raw);
    const bad = tokens === null || tokens !== undefined && tokens > maximum;
    setInvalid(bad);
    if (!bad) onChange(tokens ?? undefined);
  }
  return <div className="context-window-field">
    <Popover.Root open={open} onOpenChange={setOpen}><div ref={attach} className="context-window-input" data-invalid={invalid}>
      <input id={id} type="text" inputMode="text" autoComplete="off" aria-label={label} aria-invalid={invalid}
        value={text} placeholder="自动识别" onChange={event => change(event.target.value)} />
      <span>Tokens</span><Popover.Trigger asChild><ActionButton aria-label={`${label} 预设`}><ChevronDown size={14} /></ActionButton></Popover.Trigger>
    </div><Popover.Portal container={container}><Popover.Content className="context-window-presets" sideOffset={5} collisionPadding={12} align="end"
      data-codeghost-select-popup="" onEscapeKeyDown={event => event.stopPropagation()}>
      {presets.map(([name, tokens]) => <button key={name} type="button" onClick={() => { change(String(tokens)); setOpen(false); }}><span>{name}</span>{(value ?? effectiveTokens) === tokens && <Check size={13} />}</button>)}
      <button type="button" onClick={() => { onChange(undefined); setText(String(effectiveTokens ?? '')); setInvalid(false); setOpen(false); }}>自动识别</button>
    </Popover.Content></Popover.Portal></Popover.Root>
    {invalid && <small role="alert">请输入有效的 Token 数，例如 128K。</small>}
  </div>;
}
