import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import type { Message } from '../data/types';
import { readAttachment, readAttachmentBlob, validateAttachments, MAX_ATTACHMENTS, formatAttachmentSize, type AttachmentData } from '../api/attachments';
import type { SlashCommand } from '../api/commands';
import { ReferenceAutocomplete } from './ReferenceAutocomplete';
import { CommandAutocomplete } from './CommandAutocomplete';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import './inline-message-editor.css';

export interface InlineMessageExtras {
  attachments: AttachmentData[];
  references: NonNullable<Message['references']>;
}

export function InlineMessageEditor({ text, busy, workspacePath = '', commands, originalAttachments = [], originalReferences = [], onCancel, onSend }: {
  text: string; busy: boolean; workspacePath?: string; commands?: SlashCommand[];
  originalAttachments?: Message['attachments']; originalReferences?: Message['references'];
  onCancel: () => void; onSend: (text: string, extras: InlineMessageExtras) => void;
}) {
  const [value, setValue] = useState(text);
  const [attachments, setAttachments] = useState<AttachmentData[]>([]);
  const [missing, setMissing] = useState(originalAttachments);
  const [references, setReferences] = useState(originalReferences);
  const [suggestion, setSuggestion] = useState<{ kind: 'file' | 'command'; query: string; start: number; end: number; x: number; y: number }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef(true);
  const reading = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const disabled = busy || loading;

  const inspect = (next: string, cursor: number) => {
    setValue(next);
    const match = next.slice(0, cursor).match(/(?:^|\s)([@/])([^\s]*)$/);
    const rect = input.current?.getBoundingClientRect();
    setSuggestion(match && rect ? { kind: match[1] === '@' ? 'file' : 'command', query: match[2], start: cursor - match[2].length - 1, end: cursor, x: rect.left, y: rect.top - 6 } : undefined);
  };
  const insert = (token: string) => {
    if (!suggestion) return;
    const next = value.slice(0, suggestion.start) + token + value.slice(suggestion.end);
    setValue(next); setSuggestion(undefined);
    const cursor = suggestion.start + token.length;
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(cursor, cursor); });
  };
  const trigger = (token: string) => {
    const next = value + (value && !/\s$/.test(value) ? ' ' : '') + token;
    inspect(next, next.length);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.length, next.length); });
  };
  const add = async (read: () => Promise<AttachmentData[]>) => {
    if (reading.current || busy) return;
    reading.current = true; setLoading(true); setError('');
    try {
      const added = await read();
      const next = [...attachments, ...added.filter(item => !attachments.some(existing => existing.path === item.path))];
      validateAttachments(next);
      if (active.current) {
        setAttachments(next);
        setMissing(items => items.filter(item => !added.some(candidate => candidate.name === item.name && candidate.size === item.size)));
      }
    } catch (failure) { if (active.current) setError(failure instanceof Error ? failure.message : '无法添加附件'); }
    finally { reading.current = false; if (active.current) setLoading(false); }
  };
  const choose = () => add(async () => {
    const selected = await open({ multiple: true, directory: false, title: '添加编辑消息附件' });
    const paths = selected ? Array.isArray(selected) ? selected : [selected] : [];
    if (paths.length + attachments.length > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
    const added: AttachmentData[] = [];
    for (const path of paths) added.push(await readAttachment(path));
    return added;
  });
  const addFiles = (files: File[]) => add(async () => {
    if (files.length + attachments.length > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
    const added: AttachmentData[] = [];
    for (const file of files) added.push(await readAttachmentBlob(file, file.name));
    return added;
  });

  return <form className="inline-message-editor composer-box" aria-label="编辑当前消息"
    onDragEnter={event => { event.preventDefault(); event.stopPropagation(); }}
    onDragLeave={event => event.stopPropagation()}
    onDragOver={event => { event.preventDefault(); event.stopPropagation(); }}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); void addFiles(Array.from(event.dataTransfer.files)); }}
    onSubmit={event => {
      event.preventDefault();
      if (!disabled && !missing.length && (value.trim() || attachments.length)) onSend(value.trim(), { attachments, references });
    }}>
    {references.map((reference, index) => <details className="composer-reference" key={index}>
      <summary>引用消息 {index + 1}<button type="button" aria-label={`移除编辑引用 ${index + 1}`} disabled={disabled} onClick={() => setReferences(items => items.filter((_, position) => position !== index))}>移除</button></summary>
      <textarea aria-label={`编辑引用内容 ${index + 1}`} disabled={disabled} value={reference.text} onChange={event => setReferences(items => items.map((item, position) => position === index ? { ...item, text: event.target.value } : item))} />
    </details>)}
    {!!missing.length && <div className="inline-editor-notice" role="status">原附件需重新添加，或移除后发送。</div>}
    <div className="inline-editor-attachments">
      {missing.map((item, index) => <span className="chip" key={index}>{item.name}<Tooltip label="不再发送此原附件"><button type="button" className="x" disabled={disabled} aria-label={`移除原附件 ${item.name}`} onClick={() => setMissing(items => items.filter((_, position) => position !== index))}>×</button></Tooltip></span>)}
      {attachments.map(item => <span className="chip" key={item.path}>{item.name} · {formatAttachmentSize(item.size)}<Tooltip label="移除附件"><button type="button" className="x" disabled={disabled} aria-label={`移除编辑附件 ${item.name}`} onClick={() => setAttachments(items => items.filter(candidate => candidate.path !== item.path))}>×</button></Tooltip></span>)}
    </div>
    <textarea ref={input} autoFocus aria-label="消息内容" placeholder="修改消息，@ 引用文件或添加附件" value={value} disabled={disabled} rows={4}
      onChange={event => inspect(event.target.value, event.target.selectionStart)}
      onPaste={event => {
        const files = Array.from(event.clipboardData.files);
        if (files.length) { event.preventDefault(); event.stopPropagation(); void addFiles(files); }
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); if (suggestion) setSuggestion(undefined); else if (!disabled) onCancel(); }
        if (event.key === 'Enter' && !event.shiftKey && !suggestion) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
      }} />
    {error && <div className="inline-editor-notice" role="alert">{error}</div>}
    <div className="inline-editor-toolbar">
      <Tooltip label="添加附件" description="也可拖入文件或粘贴图片。"><button type="button" className="icon-btn" aria-label="编辑消息添加附件" disabled={disabled} onClick={() => void choose()}><I name="i-plus" size={16} /></button></Tooltip>
      <Tooltip label="引用项目文件"><button type="button" className="icon-btn" aria-label="编辑消息引用文件" disabled={disabled || !workspacePath} onClick={() => trigger('@')}><I name="i-at" size={16} /></button></Tooltip>
      <Tooltip label="选择命令"><button type="button" className="icon-btn" aria-label="编辑消息选择命令" disabled={disabled} onClick={() => trigger('/')}><I name="i-terminal" size={16} /></button></Tooltip>
      <span className="flex-sp" />
      <Tooltip label="取消编辑" shortcut="Esc"><button type="button" className="btn ghost" aria-label="取消" disabled={disabled} onClick={onCancel}>取消</button></Tooltip>
      <Tooltip label="发送修改后的消息" shortcut="Enter"><button type="submit" className="btn primary" aria-label="发送" disabled={disabled || !!missing.length || (!value.trim() && !attachments.length)}>{loading ? '读取中…' : '发送'}</button></Tooltip>
    </div>
    {suggestion?.kind === 'file' && <ReferenceAutocomplete query={suggestion.query} workspacePath={workspacePath} position={suggestion} onSelect={item => insert('@' + item.relativePath + ' ')} onClose={() => setSuggestion(undefined)} />}
    {suggestion?.kind === 'command' && <CommandAutocomplete query={suggestion.query} commands={commands} position={suggestion} onSelect={command => insert('/' + command.name + ' ')} onClose={() => setSuggestion(undefined)} />}
  </form>;
}
