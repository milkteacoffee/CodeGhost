import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Sparkles, RotateCcw, Settings2, X, Check, Pencil, LoaderCircle } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import { enhancePromptDraft } from '../api/promptEnhancement';
import { readPromptEnhancementSettings, enhancementSettingsIdentity, type PromptEnhancementSettings } from '../api/promptEnhancementSettings';
import type { EnhancementResult } from '../api/promptEnhancementRequest';
import './prompt-enhancer.css';
import { getProviderConnectionName } from '../api/providerKeyGroups';

/** 共享候选对话框，增强不会直接发送任务，迟到回执和其他位置修改的草稿不能被覆盖。 */
export function PromptEnhancer({ draft, onChange, disabled = false, onConfigure, menuItem = false,
  loadSettings = readPromptEnhancementSettings, generate, providerName = getProviderConnectionName }: {
  draft: string; onChange: (value: string) => void; disabled?: boolean; onConfigure?: () => void;
  menuItem?: boolean;
  loadSettings?: () => Promise<PromptEnhancementSettings>;
  generate?: (input: { prompt: string; expected?: string; signal?: AbortSignal }) => Promise<EnhancementResult>;
  providerName?: (id: string) => string;
}) {
  const [open, setOpen] = useState(false), [original, setOriginal] = useState(''), [preview, setPreview] = useState('');
  const [notice, setNotice] = useState(''), [applied, setApplied] = useState(''), [undo, setUndo] = useState('');
  const [settings, setSettings] = useState<PromptEnhancementSettings>();
  const [busy, setBusy] = useState(false);
  const generation = useRef(0), controller = useRef<AbortController | undefined>(undefined), pending = useRef(false);
  const close = () => { ++generation.current; controller.current?.abort(); setOpen(false); setBusy(false); };
  useEffect(() => () => { ++generation.current; controller.current?.abort(); }, []);
  const begin = async () => {
    if (pending.current) { setNotice('上一增强请求尚未结束，请稍后重试'); setOpen(true); return; }
    const current = ++generation.current;
    const request = new AbortController(); controller.current = request;
    setOriginal(draft); setOpen(true); setNotice(''); setPreview(''); setSettings(undefined); setBusy(true); pending.current = true;
    try {
      const saved = await loadSettings();
      if (generation.current !== current) return;
      setSettings(saved);
      if (saved.model && !generate) throw new Error('当前宿主未接入模型增强，请更新后重试或选择本地整理');
      const result = saved.model ? await generate!({ prompt: draft, expected: enhancementSettingsIdentity(saved), signal: request.signal })
        : { text: enhancePromptDraft(draft, saved.template) };
      if (generation.current === current && !request.signal.aborted) setPreview(result.text);
    } catch (cause) { if (generation.current === current) setNotice(cause instanceof Error ? cause.message : '增强失败，原输入已保留'); }
    finally { pending.current = false; if (generation.current === current) setBusy(false); }
  };
  const target = settings?.model;
  return <Dialog.Root open={open} onOpenChange={next => { if (next) void begin(); else close(); }}><Dialog.Trigger asChild>
    {menuItem
      ? <button type="button" className="composer-add-action" disabled={disabled}><Sparkles size={16} /><span>增强提示词</span></button>
      : <ActionButton className="composer-enhance" aria-label="增强提示词" hint="按已保存方式增强当前输入，预览后采用；可在模型设置指定增强模型" disabled={disabled}><Sparkles size={15} /></ActionButton>}
  </Dialog.Trigger><Dialog.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app') ?? undefined}>
    <Dialog.Overlay className="cg-enhancement-overlay" />
    <Dialog.Content className="cg-prompt-enhancer" aria-describedby="enhancement-description">
      <header><Sparkles size={16} /><Dialog.Title>增强提示词</Dialog.Title>
        <Dialog.Close asChild><ActionButton aria-label="关闭增强提示词"><X size={16} /></ActionButton></Dialog.Close></header>
      <div className="cg-enhancement-route"><div><strong>{target ? '自定义模型' : '本地整理'}</strong><span>·</span>
        <span>{target ? `${providerName(target.providerId)} · ${target.model}` : '结构化模板 · 不消耗 Token'}</span></div>
        <button type="button" disabled={!onConfigure} onClick={() => { close(); onConfigure?.(); }}><Settings2 size={14} />配置</button></div>
      <Dialog.Description id="enhancement-description" className="cg-enhancement-description">
        {target ? '仅增强当前输入，不读取项目文件。会产生模型用量，采用前请检查原意。' : '整理当前输入，预览后采用；增强模型与自定义模板在模型设置中配置。'}
      </Dialog.Description>
      <div className="cg-enhancement-fields"><label><span><Pencil size={14} />原始提示词</span>
        <textarea aria-label="原始提示词" value={original} readOnly rows={4} placeholder="先在输入框中填写需求" /></label>
        <label><span><Sparkles size={14} />增强后的提示词{busy && <LoaderCircle size={14} className="spin" />}</span>
          <textarea aria-label="增强后的提示词" value={preview} disabled={busy} maxLength={24000}
            onChange={event => setPreview(event.target.value)} rows={7} placeholder={busy ? '正在生成增强版本…' : '增强结果将在这里显示'} /></label>
        {notice && <p role="status">{notice}</p>}</div>
      <footer><button type="button" onClick={close}><X size={14} />保留原始版本</button>
        {applied && draft === applied && <button type="button" onClick={() => { onChange(undo); setApplied(''); close(); }}><RotateCcw size={14} />撤销上次增强</button>}
        <button type="button" className="cg-enhancement-apply" disabled={!preview.trim() || disabled || busy} onClick={() => {
          if (draft !== original) { setNotice('输入已在其他位置修改，请重新打开增强；当前输入已保留。'); return; }
          onChange(preview); setUndo(original); setApplied(preview); close();
        }}><Check size={14} />使用增强版本</button></footer>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
