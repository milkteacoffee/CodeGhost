import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AtSign, Bot, Paperclip, Plus, Slash } from 'lucide-react';
import './composer-add-menu.css';
import { Tooltip } from './Tooltip';
import { VideoAudioOption } from './VideoAudioOption';
import { useBoundedMenu } from './useBoundedMenu';

/** 将低频输入选项放在同一入口；转写偏好只影响之后添加的视频。 */
export function ComposerAddMenu({ disabled, includeVideoAudio, onVideoAudioChange, onAttach, onReference, onCommand, agentPicker, extras }: {
  disabled: boolean;
  includeVideoAudio: boolean;
  onVideoAudioChange: (value: boolean) => void;
  onAttach: () => void;
  onReference: () => void;
  onCommand: () => void;
  prompt?: string;
  agentPicker?: ReactNode;
  extras?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useBoundedMenu(panel, { anchorRef: trigger, side: 'top', gap: 10, onDismiss: () => setOpen(false) });
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLButtonElement>('.composer-add-action')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || !(event.target instanceof Node && host.current?.contains(event.target))) return;
      if (panel.current?.querySelector('[role="combobox"][aria-expanded="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const run = (action: () => void) => { setOpen(false); action(); };
  return <div className="composer-add" ref={host} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  }}>
    <Tooltip label="添加内容" description="添加附件、引用项目文件，或使用常用命令。" placement="top" suppressed={open}>
      <button type="button" className={`icon-btn cg-composer-add-trigger${includeVideoAudio ? ' has-option' : ''}`} ref={trigger}
        aria-label="添加内容" aria-expanded={open} aria-controls={open ? panelId : undefined}
        disabled={disabled} onClick={() => setOpen(value => !value)}><Plus size={16} /></button>
    </Tooltip>
    {/* 预约与增强使用独立弹窗，收起菜单时保留弹窗状态和撤销记录。 */}
    <div hidden={!open} id={panelId} className="composer-add-panel" ref={open ? panel : null} role="group" aria-label="添加内容选项"
      onKeyDown={event => {
        if (event.defaultPrevented || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          '.composer-add-action:enabled, .composer-video-row input:enabled, .composer-video-row button:enabled'));
        const index = items.indexOf(event.target as HTMLElement);
        if (index < 0) return;
        event.preventDefault();
        event.stopPropagation();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }}>
      <div className="composer-add-section" role="group" aria-label="添加素材">
        <button type="button" className="composer-add-action" data-dialog-initial onClick={() => run(onAttach)}>
          <Paperclip size={16} /><span>添加附件</span>
        </button>
        <button type="button" className="composer-add-action" aria-label="引用项目文件" onClick={() => run(onReference)}>
          <AtSign size={16} /><span>引用项目文件</span><kbd>@</kbd>
        </button>
      </div>
      <div className="composer-add-section" role="group" aria-label="任务工具">
        <button type="button" className="composer-add-action" aria-label="打开斜杠命令" onClick={() => run(onCommand)}>
          <Slash size={16} /><span>斜杠命令</span><kbd>/</kbd>
        </button>
        {extras}
      </div>
      <div className="composer-add-section" role="group" aria-label="输入偏好">
        {agentPicker && <div className="composer-agent-picker"><Bot size={16} aria-hidden="true" />{agentPicker}</div>}
        {open && <VideoAudioOption checked={includeVideoAudio} disabled={disabled} onChange={onVideoAudioChange} />}
      </div>
    </div>
  </div>;
}
