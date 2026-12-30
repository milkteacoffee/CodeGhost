import { useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, ClipboardList, MessageCircleQuestion, Sparkles, Zap } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import { EXECUTION_LABELS, WISH_OPTION } from '../api/executionLabels';
import type { ExecMode } from '../data/types';
import './execution-mode-colors.css';

export interface ExecutionModeOption { id: string; name: string; desc: string; disabled?: boolean }
export const DESKTOP_EXECUTION_OPTIONS = [
  ...(['autoedit', 'plan', 'fullauto'] as ExecMode[]).map(id => ({ id, ...EXECUTION_LABELS[id] })),
  WISH_OPTION,
];
export const IDE_EXECUTION_OPTIONS: ExecutionModeOption[] = [
  { id: 'plan', ...EXECUTION_LABELS.plan },
  { id: 'confirm-changes', ...EXECUTION_LABELS.autoedit },
  { id: 'fullauto', ...EXECUTION_LABELS.fullauto },
];
const CHAT_ONLY = { id: 'chat', name: '纯对话', desc: '仅在会话中问答，选择执行方式后才启用开发工具。' };
const LEGACY_OPTIONS: ExecutionModeOption[] = [
  { id: 'safe', name: '安全自动', desc: '在已授权范围自动执行，保留高风险确认。' },
  { id: 'ask-all', name: '逐项审批', desc: '每项操作前确认。' },
  { id: 'read-only', name: '只读', desc: '仅查看与分析，不修改项目。' },
];

/** 两端共用真实菜单和交互；旧权限单独保留，不将安全自动冒充完整访问。 */
const semantic = (id: string) => ['plan', 'read-only'].includes(id) ? { tone: 'read', Icon: ClipboardList }
  : id === 'wish' ? { tone: 'wish', Icon: Sparkles }
  : id === 'fullauto' ? { tone: 'full', Icon: Zap } : { tone: 'approval', Icon: MessageCircleQuestion };

export function ExecutionModeMenu({ value, onChange, disabled = false, ide = false, note, wish = false,
  open: controlledOpen, onOpenChange }: {
  value: string; onChange: (value: string) => void; disabled?: boolean; ide?: boolean; note?: string;
  open?: boolean; onOpenChange?: (open: boolean) => void; wish?: boolean;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const options = ide ? IDE_EXECUTION_OPTIONS : DESKTOP_EXECUTION_OPTIONS;
  const selected = [CHAT_ONLY, ...options, ...LEGACY_OPTIONS].find(item => item.id === value);
  const menu = useRef<HTMLDivElement>(null);
  const choosingWish = useRef(false);
  const choose = (id: string) => { choosingWish.current = id === 'wish'; onChange(id); setOpen(false); };
  const SelectedIcon = semantic(value).Icon;
  const items = (list: ExecutionModeOption[]) => list.map(item => {
    const { Icon, tone } = semantic(item.id);
    if (item.id === 'wish') return <button key={item.id} type="button" role="menuitemcheckbox" aria-checked={wish}
      disabled={value === 'chat'} data-permission-tone={tone} onClick={() => choose(item.id)}>
      <Icon size={15} /><span><strong>{item.name}</strong><small>沿用当前权限，限时打磨与复验</small></span>
      <i aria-hidden="true" className="cg-wish-switch" />
    </button>;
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
      <span>{selected?.name ?? value}</span>
      <ChevronDown size={10} />
    </ActionButton>
  </Popover.Trigger><Popover.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
    <Popover.Content className="cg-execution-menu" side="top" align="start" sideOffset={8} collisionPadding={10}
      ref={menu}
      onOpenAutoFocus={event => {
        const current = menu.current?.querySelector<HTMLButtonElement>('[role=menuitemradio][aria-checked=true]:not(:disabled)')
          ?? menu.current?.querySelector<HTMLButtonElement>('[role=menuitemradio]:not(:disabled)');
        if (current) { event.preventDefault(); current.focus(); }
      }}
      onCloseAutoFocus={event => {
        // 许愿时由输入框接收焦点，避免触发器的提示盖住期望目标。
        // 关闭的异步回调可能晚于下一次打开，不能把新菜单的焦点抢回按钮。
        if (menu.current || choosingWish.current) event.preventDefault();
        choosingWish.current = false;
      }}
      onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role^=menuitem]:not(:disabled)'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        event.preventDefault(); buttons[next]?.focus();
      }}>
      <div role="menu" aria-label="执行方式选项">{items(options)}</div>
      {note && <div className="cg-execution-note">
        <div>{note}</div>
        {!ide && value !== 'fullauto' && value !== 'chat' && <div>放手去做时，本机命令可访问项目外文件。</div>}
      </div>}
      {ide && <details><summary>兼容权限选项</summary><div role="menu" aria-label="兼容权限选项">{items(LEGACY_OPTIONS)}</div></details>}
    </Popover.Content></Popover.Portal></Popover.Root>;
}
