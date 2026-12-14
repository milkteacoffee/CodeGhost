import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { I } from './Icons';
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
    host.current?.querySelector<HTMLButtonElement>('.composer-add-panel button')?.focus();
    const outside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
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
  return <><div className="composer-add" ref={host} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  }}>
    <Tooltip label="添加内容" description="添加附件、引用项目文件，或使用常用命令。" placement="top">
      <button type="button" className={`icon-btn cg-composer-add-trigger${includeVideoAudio ? ' has-option' : ''}`} ref={trigger}
        aria-label="添加内容" aria-expanded={open} aria-controls={open ? panelId : undefined}
        disabled={disabled} onClick={() => setOpen(value => !value)}><I name="i-plus" size={16} /></button>
    </Tooltip>
    {open && <div id={panelId} className="composer-add-panel" ref={panel} role="group" aria-label="添加内容选项">
      <Tooltip label="添加附件" description="选择文档、图片、音频或视频；也可直接拖放或粘贴文件。" placement="top">
        <button type="button" className="composer-add-action" onClick={() => run(onAttach)}><I name="i-clip" /><span>添加附件</span></button>
      </Tooltip>
      <Tooltip label="引用项目文件" description="搜索当前项目中的文件和文件夹。" placement="top">
        <button type="button" className="composer-add-action" aria-label="引用项目文件" onClick={() => run(onReference)}><I name="i-at" /><span>引用项目文件</span><kbd>@</kbd></button>
      </Tooltip>
      <Tooltip label="斜杠命令" description="选择常用工作流并填入任务输入框。" placement="top">
        <button type="button" className="composer-add-action" aria-label="打开斜杠命令" onClick={() => run(onCommand)}><I name="i-slash" /><span>斜杠命令</span><kbd>/</kbd></button>
      </Tooltip>
      {agentPicker && <div className="composer-add-options">{agentPicker}</div>}
      {extras && <div className="composer-add-options">{extras}</div>}
      <div className="composer-add-options"><VideoAudioOption checked={includeVideoAudio} disabled={disabled} onChange={onVideoAudioChange} /></div>
    </div>}
  </div><button type="button" className="sel composer-shortcut" aria-label="打开斜杠命令" disabled={disabled} onClick={onCommand}>/</button>
    <button type="button" className="sel composer-shortcut" aria-label="引用项目文件" disabled={disabled} onClick={onReference}>@</button></>;
}
