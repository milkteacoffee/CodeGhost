import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import type { Message } from '../data/types';
import { readAttachment, readAttachmentBlob, validateAttachments, MAX_ATTACHMENTS, type AttachmentData } from '../api/attachments';
import { restoreAttachmentSlots, type AttachmentRecipient, type AttachmentSlot } from '../api/messageResources';
import { parseClipboardMessage } from '../api/messageClipboard';
import { containsPastedCredential } from '../api/pasteConfig/chatGuard';
import { ComposerEditor } from './ComposerFrame';
import { withImageLabels } from '../api/attachmentContent';
import { OrderedAttachments } from './OrderedAttachments';
import type { SlashCommand } from '../api/commands';
import { ReferenceAutocomplete } from './ReferenceAutocomplete';
import { CommandAutocomplete } from './CommandAutocomplete';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import './inline-message-editor.css';

function labelSlots(slots: AttachmentSlot[]): AttachmentSlot[] {
  const labels = withImageLabels(slots.flatMap(slot => 'data' in slot ? [slot.data] : []));
  let index = 0;
  return slots.map(slot => {
    if ('missing' in slot) return slot;
    const data = labels[index++];
    return data === slot.data ? slot : { data };
  });
}

export interface InlineMessageExtras {
  attachments: AttachmentData[];
  references: NonNullable<Message['references']>;
  recipient?: AttachmentRecipient;
}

export function InlineMessageEditor({ text, busy, workspacePath = '', commands, originalAttachments = [], originalReferences = [], onCancel, onSend, recipient, recipientLabel, initialSlots }: {
  text: string; busy: boolean; workspacePath?: string; commands?: SlashCommand[];
  originalAttachments?: Message['attachments']; originalReferences?: Message['references'];
  recipient?: AttachmentRecipient; recipientLabel?: string; initialSlots?: AttachmentSlot[];
  onCancel: () => void; onSend: (text: string, extras: InlineMessageExtras) => void;
}) {
  const [value, setValue] = useState(text);
  const [slots, setSlots] = useState<AttachmentSlot[]>(() => labelSlots(initialSlots ?? originalAttachments.map(missing => ({ missing }))));
  const attachments = slots.flatMap(slot => 'data' in slot ? [slot.data] : []);
  const missing = slots.filter(slot => 'missing' in slot);
  const [restoring, setRestoring] = useState(!initialSlots && originalAttachments.some(item => item.resourceId));
  const [references, setReferences] = useState(originalReferences);
  const [suggestion, setSuggestion] = useState<{ kind: 'file' | 'command'; query: string; start: number; end: number; x: number; y: number }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef(true);
  const reading = useRef(false);
  const original = useRef(originalAttachments);
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    if (restoring) void restoreAttachmentSlots(original.current, controller.signal).then(next => {
      if (!controller.signal.aborted) setSlots(labelSlots(next));
    }).catch(() => {
      if (!controller.signal.aborted) setError('附件读取失败，请逐项补充或移除');
    }).finally(() => { if (!controller.signal.aborted) setRestoring(false); });
    return () => { active.current = false; controller.abort(); };
  }, [restoring]);
  // 加载原件时文本框暂不可用，恢复后仅在用户没有转移焦点时补上自动聚焦。
  useEffect(() => {
    if (!restoring && document.activeElement === document.body) input.current?.focus();
  }, [restoring]);
  const disabled = busy || loading || restoring;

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
  const add = async (read: () => Promise<AttachmentData[]>, replace?: number, insertText = '') => {
    if (reading.current || disabled) return;
    if (containsPastedCredential(insertText)) { setError('检测到认证信息，已阻止粘贴'); return; }
    const start = input.current?.selectionStart ?? value.length, end = input.current?.selectionEnd ?? start;
    reading.current = true; setLoading(true); setError('');
    try {
      const added = await read();
      const next = [...slots];
      if (replace !== undefined && added.length) {
        if (added.length !== 1) throw new Error('每次只能补充一个附件');
        const slot = next[replace];
        const imageLabel = 'missing' in slot ? slot.missing.imageLabel : slot.data.imageLabel;
        next[replace] = { data: added[0].kind === 'image' && imageLabel ? { ...added[0], imageLabel } : added[0] };
      } else next.push(...added.map(data => ({ data })));
      if (next.length > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
      validateAttachments(next.flatMap(slot => 'data' in slot ? [slot.data] : []));
      if (active.current) {
        if (added.length) setSlots(labelSlots(next));
        if (insertText) {
          setValue(value.slice(0, start) + insertText + value.slice(end)); setSuggestion(undefined);
          const cursor = start + insertText.length;
          requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(cursor, cursor); });
        }
      }
    } catch (failure) { if (active.current) setError(failure instanceof Error ? failure.message : '无法添加附件'); }
    finally { reading.current = false; if (active.current) setLoading(false); }
  };
  const choose = (replace?: number) => add(async () => {
    const target = replace === undefined ? undefined : slots[replace];
    const selected = await open({ multiple: !target, directory: false, title: target && 'missing' in target ? `补充原附件 ${target.missing.name}` : '添加编辑消息附件' });
    const paths = selected ? Array.isArray(selected) ? selected : [selected] : [];
    if (paths.length + slots.length - Number(!!target) > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
    const added: AttachmentData[] = [];
    for (const path of paths) added.push(await readAttachment(path));
    return added;
  }, replace);
  const addFiles = (files: File[], text = '') => add(async () => {
    if (files.length + slots.length > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
    const added: AttachmentData[] = [];
    for (const file of files) added.push(await readAttachmentBlob(file, file.name));
    return added;
  }, undefined, text);

  return <form className="inline-message-editor composer-box" aria-label="编辑当前消息"
    onDragEnter={event => { event.preventDefault(); event.stopPropagation(); }}
    onDragLeave={event => event.stopPropagation()}
    onDragOver={event => { event.preventDefault(); event.stopPropagation(); }}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); if (event.dataTransfer.files.length) void addFiles(Array.from(event.dataTransfer.files)); }}
    onSubmit={event => {
      event.preventDefault();
      if (!disabled && !missing.length && (value.trim() || attachments.length)) onSend(value.trim(), { attachments, references, recipient });
    }}>
    {references.map((reference, index) => <details className="composer-reference" key={index}>
      <summary>引用消息 {index + 1}<button type="button" aria-label={`移除编辑引用 ${index + 1}`} disabled={disabled} onClick={() => setReferences(items => items.filter((_, position) => position !== index))}>移除</button></summary>
      <textarea aria-label={`编辑引用内容 ${index + 1}`} disabled={disabled} value={reference.text} onChange={event => setReferences(items => items.map((item, position) => position === index ? { ...item, text: event.target.value } : item))} />
    </details>)}
    {restoring ? <div role="status">正在恢复原附件…</div> : !!missing.length && <div className="inline-editor-notice" role="status">{missing.length} 个附件不可用，请补充或移除。</div>}
    {!!attachments.length && recipientLabel && <div className="inline-editor-notice">附件将发送给 {recipientLabel}</div>}
    <div className="inline-editor-attachments">
      {!restoring && <OrderedAttachments editor items={slots} onChange={setSlots} disabled={disabled} replace={index => void choose(index)} onReference={label => void add(async () => [], undefined, label)} />}
    </div>
    <ComposerEditor ref={input} autoFocus localPaste aria-label="消息内容" placeholder="修改消息，@ 引用文件或添加附件" value={value} disabled={disabled} rows={4}
      editHistory={{ draft: value, extras: slots, attachments, references, resetWhileLoading: restoring, restore: next => {
        setValue(next.draft); setSlots(next.extras as AttachmentSlot[]); setReferences(next.references ?? []); setSuggestion(undefined);
      } }}
      onChange={event => inspect(event.target.value, event.target.selectionStart)}
      onPaste={event => {
        try {
          const message = parseClipboardMessage(event.clipboardData.getData('text/html'));
          const files = Array.from(event.clipboardData.files);
          const plain = event.clipboardData.getData('text/plain');
          if (!message && !files.length && !containsPastedCredential(plain)) return;
          event.preventDefault(); event.stopPropagation();
          if (message) void add(async () => message.attachments, undefined, message.text);
          else void addFiles(files, plain);
        } catch (failure) {
          event.preventDefault(); setError(failure instanceof Error ? failure.message : '粘贴失败，原输入已保留');
        }
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); if (suggestion) setSuggestion(undefined); else if (!disabled) onCancel(); }
        if (event.key === 'Enter' && !event.shiftKey && !suggestion) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
      }} />
    {error && <div className="inline-editor-notice" role="alert">{error}</div>}
    <div className="inline-editor-toolbar">
      <Tooltip label={missing.length === 1 ? `补充 ${missing[0].missing.name}` : '添加附件'} description="也可拖入文件或粘贴图片。"><button type="button" className="icon-btn" aria-label="编辑消息添加附件" disabled={disabled} onClick={() => void choose(missing.length === 1 ? slots.indexOf(missing[0]) : undefined)}><I name="i-plus" size={16} /></button></Tooltip>
      <Tooltip label="引用项目文件"><button type="button" className="icon-btn" aria-label="编辑消息引用文件" disabled={disabled || !workspacePath} onClick={() => trigger('@')}><I name="i-at" size={16} /></button></Tooltip>
      <Tooltip label="选择命令"><button type="button" className="icon-btn" aria-label="编辑消息选择命令" disabled={disabled} onClick={() => trigger('/')}><I name="i-terminal" size={16} /></button></Tooltip>
      <span className="flex-sp" />
      <Tooltip label="取消编辑" shortcut="Esc"><button type="button" className="btn ghost" aria-label="取消" disabled={busy} onClick={onCancel}>取消</button></Tooltip>
      <Tooltip label="发送修改后的消息" shortcut="Enter"><button type="submit" className="btn primary" aria-label="发送" disabled={disabled || !!missing.length || (!value.trim() && !attachments.length)}>{loading ? '读取中…' : '发送'}</button></Tooltip>
    </div>
    {suggestion?.kind === 'file' && <ReferenceAutocomplete query={suggestion.query} workspacePath={workspacePath} position={suggestion} onSelect={item => insert('@' + item.relativePath + ' ')} onClose={() => setSuggestion(undefined)} />}
    {suggestion?.kind === 'command' && <CommandAutocomplete query={suggestion.query} commands={commands} position={suggestion} onSelect={command => insert('/' + command.name + ' ')} onClose={() => setSuggestion(undefined)} />}
  </form>;
}
