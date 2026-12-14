import { useEffect, useRef, useState } from 'react';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

interface SessionTitleProps {
  title: string;
  available: boolean;
  subtitle?: string;
  onRename: (title: string) => void;
}

/** 标题原位编辑；Enter 保存、Escape 取消，中文输入法确认不触发提交。 */
export function SessionTitle({ title, available, subtitle, onRename }: SessionTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) { input.current?.select(); } }, [editing]);
  const save = () => {
    const next = draft.trim();
    if (!next) { setInvalid(true); input.current?.focus(); return; }
    onRename(next.slice(0, 120));
    setEditing(false);
  };
  if (!editing) {
    return <Tooltip label="点击重命名会话" description={available ? title : '发送任务后可以修改会话名称。'} placement="bottom">
      <button className="chat-title chat-title-button" type="button" disabled={!available}
        aria-label="重命名当前会话" title={title} onClick={() => { setDraft(title); setInvalid(false); setEditing(true); }}>
        <span><span>{title}</span>{subtitle && <small className="chat-title-time">{subtitle}</small>}</span><I name="i-edit" size={12} />
      </button>
    </Tooltip>;
  }
  return <form className="chat-title-editor" aria-label="编辑会话标题" onSubmit={event => { event.preventDefault(); save(); }}>
    <input ref={input} autoFocus value={draft} maxLength={120} aria-label="新的会话名称" aria-invalid={invalid}
      placeholder={invalid ? '名称不能为空' : '会话名称'} onChange={event => { setDraft(event.target.value); setInvalid(false); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) { if (event.key === 'Enter') { event.preventDefault(); } return; }
        if (event.key === 'Escape') { event.preventDefault(); setEditing(false); }
      }} />
    <Tooltip label="保存会话标题" description="保存后同步侧栏与历史记录。" placement="bottom"><button type="submit" className="icon-btn" aria-label="保存会话标题"><I name="i-check" size={14} /></button></Tooltip>
    <Tooltip label="取消标题修改" description="保留原来的会话标题。" placement="bottom"><button type="button" className="icon-btn" aria-label="取消标题修改" onClick={() => setEditing(false)}><I name="i-x" size={14} /></button></Tooltip>
    {invalid && <span className="sr-only" role="alert">会话名称不能为空</span>}
  </form>;
}
