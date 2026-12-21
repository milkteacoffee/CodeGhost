import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Eye, ShieldAlert, Zap } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import { EXECUTION_LABELS } from '../api/executionLabels';
import type { ExecMode } from '../data/types';
import './execution-mode-colors.css';

export interface ExecutionModeOption { id: string; name: string; desc: string; disabled?: boolean }
export const DESKTOP_EXECUTION_OPTIONS = (['plan', 'autoedit', 'fullauto'] as ExecMode[])
  .map(id => ({ id, ...EXECUTION_LABELS[id] }));
export const IDE_EXECUTION_OPTIONS: ExecutionModeOption[] = [
  { id: 'plan', ...EXECUTION_LABELS.plan },
  { id: 'confirm-changes', ...EXECUTION_LABELS.autoedit },
  { id: 'fullauto', ...EXECUTION_LABELS.fullauto },
];
const LEGACY_OPTIONS: ExecutionModeOption[] = [
  { id: 'safe', name: '安全自动', desc: '在已授权范围自动执行，保留高风险确认。' },
  { id: 'ask-all', name: '逐项审批', desc: '每项操作前确认。' },
  { id: 'read-only', name: '只读', desc: '仅查看与分析，不修改项目。' },
];

/** 两端共用真实菜单和交互；旧权限单独保留，不将安全自动冒充完整访问。 */
const semantic = (id: string) => ['plan', 'read-only'].includes(id) ? { tone: 'read', Icon: Eye }
  : id === 'fullauto' ? { tone: 'full', Icon: Zap } : { tone: 'approval', Icon: ShieldAlert };

export function ExecutionModeMenu({ value, onChange, disabled = false, ide = false, note,
  open: controlledOpen, onOpenChange }: {
  value: string; onChange: (value: string) => void; disabled?: boolean; ide?: boolean; note?: string;
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const options = ide ? IDE_EXECUTION_OPTIONS : DESKTOP_EXECUTION_OPTIONS;
  const selected = [...options, ...LEGACY_OPTIONS].find(item => item.id === value);
  const choose = (id: string) => { onChange(id); setOpen(false); };
  const SelectedIcon = semantic(value).Icon;
  const items = (list: ExecutionModeOption[]) => list.map(item => {
    const { Icon, tone } = semantic(item.id);
    return <button key={item.id} type="button" role="menuitemradio" aria-checked={value === item.id}
      data-permission-tone={tone}
      disabled={item.disabled} onClick={() => choose(item.id)}>
      <Icon size={14} /><span><strong>{item.name}</strong><small>{item.desc}</small></span>
      {value === item.id && <Check size={14} />}
    </button>;
  });
  return <Popover.Root open={open} onOpenChange={setOpen}><Popover.Trigger asChild>
    <ActionButton className="sel cg-execution-trigger" data-permission-tone={semantic(value).tone} aria-label={'执行方式：' + (selected?.name ?? value)}
      hint={selected?.desc} disabled={disabled}>
      <SelectedIcon size={14} />
      <span>{value === 'fullauto'
        ? <><span className="cg-execution-name">{selected?.name ?? value} · </span>自动执行</>
        : selected?.name ?? value}</span>
      <ChevronDown size={10} />
    </ActionButton>
  </Popover.Trigger><Popover.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
    <Popover.Content className="cg-execution-menu" side="top" align="start" sideOffset={8} collisionPadding={10}
      onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]:not(:disabled)'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        event.preventDefault(); buttons[next]?.focus();
      }}>
      {note && <p className="cg-execution-note">{note}</p>}
      <div role="menu" aria-label="执行方式选项">{items(options)}</div>
      {ide && <details><summary>兼容权限选项</summary><div role="menu" aria-label="兼容权限选项">{items(LEGACY_OPTIONS)}</div></details>}
    </Popover.Content></Popover.Portal></Popover.Root>;
}
