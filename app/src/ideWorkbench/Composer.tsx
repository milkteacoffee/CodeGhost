import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { AttachmentCard, type AttachmentPreview } from '../components/AttachmentCard';
import { ActionButton, ActionTooltip } from '../components/ActionTooltip';
import { ComposerSendButton } from '../components/ComposerButtons';
import { ModelPicker } from './ComposerPickers';
import { ExecutionModeMenu } from '../components/ExecutionModeMenu';
import { ComposerActions } from './ComposerActions';
import { ContextIndicator } from './ContextIndicator';
import type { ContextRuntime } from './contextPresentation';
import type { ExecutionEvent, ProviderConfiguration, Snapshot } from './protocol';
import { ComposerSurface, ComposerToolbar, ComposerSlot, ComposerEditor } from '../components/ComposerFrame';
import { PromptEnhancer } from '../components/PromptEnhancer';
import { request } from './protocol';
import { DEFAULT_ENHANCEMENT_TEMPLATE } from '../api/promptEnhancement';
import { splitFileReferences, joinFileReferences, appendLocalFileReference } from '../api/localFileBrowser';
import { FileReferenceChips } from '../components/FileReferenceChips';
import { copyMessageContent, parseClipboardMessage } from '../api/messageClipboard';
import { validateAttachments } from '../api/attachments';
import { GitRemoteControls } from '../components/GitRemoteControls';
import { ideGitRemote } from './gitRemote';
import { ComposerVoiceInput } from '../components/ComposerVoiceInput';
import { ideVoiceInput } from './voiceInput';

/** 输入区只投影当前面板状态，文件与模型写入仍通过宿主原有桥接。 */
export function Composer({ input, ...props }: {
  snapshot?: Snapshot; draft: string; cache: Record<string, AttachmentPreview>; english: boolean;
  input: RefObject<HTMLTextAreaElement | null>; configuration?: ProviderConfiguration;
  selection?: { providerId: string; model: string }; selecting: boolean; sending?: boolean;
  insertMenu: ReactNode;
  context?: ExecutionEvent['context']; usage?: ExecutionEvent['usage']; contextRuntime?: ContextRuntime;
  onDraft: (value: string) => void; onFiles: (files: File[]) => Promise<void>; onSend: () => void; onStop: () => void;
  onRemoveAttachment: (index: number) => void; onRemoveReference: (index: number) => void; onReference: () => void;
  onInsert: (kind: 'commands' | 'agents' | 'presets') => void;
  onMode: (value: string) => void; onModel: (providerId: string, model: string) => void;
  onInteractionMode?: (value: 'chat' | 'execute') => void;
  onReasoning: (value: string) => void; onConfigure: () => void; onError: (message: string) => void;
  onRefreshModels?: (catalog?: boolean) => Promise<void>; refreshingModels?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const latestProps = useRef(props);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const referenceIdentity = `${props.snapshot?.workspace}:${props.snapshot?.sessionId}:${props.snapshot?.conversations?.find(item => item.selected)?.id}`;
  const referenceEpoch = useRef({ key: referenceIdentity, value: 0 });
  useLayoutEffect(() => {
    latestProps.current = props;
    if (referenceEpoch.current.key !== referenceIdentity) referenceEpoch.current = { key: referenceIdentity, value: referenceEpoch.current.value + 1 };
  });
  const referencePending = useRef(false);
  const [choosingReference, setChoosingReference] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const changeReference = async (path?: string) => {
    const current = latestProps.current;
    if (!mounted.current || referencePending.current || !current.snapshot || current.snapshot.running || current.snapshot.querying
      || current.sending || current.selecting) return;
    referencePending.current = true; setChoosingReference(true);
    const epoch = referenceEpoch.current.value;
    const stillCurrent = () => mounted.current && epoch === referenceEpoch.current.value;
    try {
      const result = await request<{ path?: string; cancelled?: boolean }>(path ? 'revokeReferenceRoot' : 'chooseReferenceRoot', path ? { path } : {});
      if (!stillCurrent()) return;
      const latest = latestProps.current;
      if (result.path && !result.cancelled) latest.onDraft(appendLocalFileReference(latest.draft, result.path));
    } catch (error) {
      if (stillCurrent()) latestProps.current.onError(error instanceof Error ? error.message : '参考目录操作未完成');
    } finally { referencePending.current = false; if (mounted.current) setChoosingReference(false); }
  };
  const [dragging, setDragging] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const uploading = useRef(false);
  const addFiles = async (files: File[]) => {
    if (!files.length || uploading.current) return;
    uploading.current = true; setAttaching(true);
    try { await props.onFiles(files); } catch (error) { props.onError(error instanceof Error ? error.message : '附件未能添加，请重试'); }
    finally { uploading.current = false; setAttaching(false); }
  };
  const snapshot = props.snapshot;
  const english = props.english;
  const disabled = !snapshot || snapshot.querying || props.selecting || props.sending || attaching || choosingReference;
  const quote = /^(\[引用[^\n]+\]\(#[^)]+\)|引用[^\n]+)\n((?:>[^\n]*\n)+)\n/.exec(props.draft);
  const quotePrefix = quote?.[0] ?? '';
  const referenced = splitFileReferences(props.draft.slice(quotePrefix.length));
  return <ComposerSurface className={'ide-composer' + (dragging ? ' is-dragging' : '')} onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); event.dataTransfer.dropEffect = 'copy'; }
  }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
    onDrop={event => { event.preventDefault(); setDragging(false); void addFiles(Array.from(event.dataTransfer.files)); }}>
    {dragging && <div className="ide-drop-hint">{english ? 'Drop to attach' : '松开即可添加附件'}</div>}
    <div className="ide-attachment-row" aria-label="待发送附件">{snapshot?.attachments.map((item, index) =>
      <AttachmentCard key={item.path} attachment={props.cache[item.path] ?? item} onRemove={() => props.onRemoveAttachment(index)} />)}</div>
    {props.insertMenu}
    {snapshot?.referenceRoots?.length ? <div className="ide-attachment-row" aria-label="已授权只读参考目录">
      {snapshot.referenceRoots.map(path => <ActionTooltip key={path} label={`撤销只读参考授权（不删除文件）：${path}`}>
        <ActionButton disabled={disabled || snapshot.running} onClick={() => void changeReference(path)} aria-label={`撤销参考目录：${path}`}>
          <FolderOpen size={12} /><span>{path.split(/[\\/]/).filter(Boolean).pop()} · 只读</span><X size={12} />
        </ActionButton></ActionTooltip>)}
    </div> : null}
    {quote && <div className="ide-composer-quote"><span>{quote[2].replace(/^> ?/gm, '').trim()}</span>
      <ActionButton aria-label="移除消息引用" onClick={() => props.onDraft(props.draft.slice(quotePrefix.length))}><X size={12} /></ActionButton></div>}
    <FileReferenceChips paths={referenced.paths} onRemove={index => props.onDraft(quotePrefix + joinFileReferences(referenced.text, referenced.paths.filter((_, position) => index !== position)))} />
    <ComposerEditor ref={input} aria-label="任务输入框" rows={2} value={referenced.text} pasteKey={snapshot?.sessionId + ':' + snapshot?.conversations?.find(item => item.selected)?.id}
      onCopyAll={() => { const items = (snapshot?.attachments ?? []).map(item => props.cache[item.path] ?? item);
        void copyMessageContent(props.draft, items as import('../api/messageResources').SavedAttachment[], async item => {
          const value = item as import('../api/attachments').AttachmentData;
          if (!value.content) throw new Error('附件原内容尚未读取，请单独复制图片或重试'); return value;
        }).catch(error => props.onError(error instanceof Error ? error.message : '复制失败')); }}
      readOnly={props.sending}
      placeholder={english ? 'Describe a task…' : '输入需求…'}
      onChange={event => props.onDraft(quotePrefix + joinFileReferences(event.target.value, referenced.paths))} onPaste={event => {
        try {
          const message = parseClipboardMessage(event.clipboardData.getData('text/html'));
          if (message) {
            event.preventDefault();
            validateAttachments(message.attachments);
            if ((snapshot?.attachments.length ?? 0) + message.attachments.length > 20) throw new Error('附件最多20个，原输入已保留');
            const start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd;
            void (async () => {
              await request('pasteMessage', { attachments: message.attachments, sessionId: snapshot?.sessionId ?? '',
                conversationId: snapshot?.conversations?.find(item => item.selected)?.id });
              if (input.current?.value !== referenced.text) throw new Error('输入已变化，附件已加入，请核对后粘贴文字；没有覆盖新输入');
              props.onDraft(quotePrefix + joinFileReferences(referenced.text.slice(0, start) + message.text + referenced.text.slice(end), referenced.paths));
            })().catch(error => props.onError(error instanceof Error ? error.message : '消息粘贴未完成，请检查附件'));
            return;
          }
        } catch (error) { event.preventDefault(); props.onError(error instanceof Error ? error.message : '粘贴失败，原输入已保留'); return; }
        const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
        if (files.length) { event.preventDefault();
          const text = event.clipboardData.getData('text/plain');
          if (text) props.onDraft(quotePrefix + joinFileReferences(referenced.text.slice(0, event.currentTarget.selectionStart) + text + referenced.text.slice(event.currentTarget.selectionEnd), referenced.paths));
          void addFiles(files);
        }
      }} onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          event.preventDefault(); if (!disabled && !referencePending.current) props.onSend();
        }
      }} />
    <ComposerToolbar className="ide-composer-bottom" aria-label="任务输入工具栏">
      <ComposerSlot name="shortcuts"><input ref={fileInput} className="ide-file-input" aria-label="选择附件文件" type="file" multiple
        accept="image/png,image/jpeg,image/gif,image/webp,text/*,.ts,.tsx,.java,.json,.md,.sql,.py,.rs"
        onChange={event => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
        <ComposerActions extras={<>      <ComposerSlot name="enhance"><PromptEnhancer draft={referenced.text} onChange={value => props.onDraft(quotePrefix + joinFileReferences(value, referenced.paths))} disabled={disabled || snapshot?.running}
        onConfigure={props.onConfigure} providerName={id => props.configuration?.providers.find(provider => provider.id === id)?.name ?? id}
        loadSettings={async () => {
          const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration' });
          return result.promptEnhancement ?? { template: DEFAULT_ENHANCEMENT_TEMPLATE };
        }} generate={async input => {
          input.signal?.throwIfAborted();
          const result = await request<import('../api/promptEnhancementRequest').EnhancementResult>('inspect', {
            operation: 'workspace', payload: { action: 'enhancePrompt', prompt: input.prompt, expected: input.expected },
          });
          input.signal?.throwIfAborted(); return result;
        }} />
      </ComposerSlot>
</>} english={english} onReference={props.onReference} onInsert={props.onInsert} onAttach={() => fileInput.current?.click()} /></ComposerSlot>
      <ComposerSlot name="project"><div className="ide-project-context" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) { setContextOpen(false); }
      }} onKeyDown={event => { if (event.key === 'Escape') { setContextOpen(false); } }}>
        <ActionTooltip label={`项目与上下文：${snapshot?.workspace || '未打开'}`}>
          <ActionButton className="ide-project-chip" disabled={disabled || snapshot?.running} onClick={() => setContextOpen(value => !value)}
            aria-label="项目与上下文" aria-expanded={contextOpen}>
            <FolderOpen size={14} /><span>{snapshot?.workspace?.split(/[\\/]/).filter(Boolean).pop() || '项目'} +</span></ActionButton></ActionTooltip>
        {contextOpen && <div className="ide-project-context-menu" role="group" aria-label="项目上下文选项">
          <button type="button" onClick={() => { setContextOpen(false); void request('chooseProject').catch(cause => props.onError(cause instanceof Error ? cause.message : '项目打开失败')); }}>切换项目…</button>
          <button type="button" onClick={() => { setContextOpen(false); props.onReference(); }}>引用项目文件…</button>
          <button type="button" onClick={() => { setContextOpen(false); void changeReference(); }}>添加只读参考目录…</button>
          <GitRemoteControls workspacePath={snapshot?.workspace} transport={ideGitRemote} canCancel={false} disabled={disabled || snapshot?.running} />
        </div>}
      </div></ComposerSlot>
      <span className="cg-composer-divider" aria-hidden="true" />
      <ComposerSlot name="execution"><ExecutionModeMenu value={snapshot?.interactionMode === 'chat' ? 'plan' : snapshot?.permission ?? 'confirm-changes'} ide
        note={snapshot?.interactionMode === 'chat' ? '此历史会话仍为纯对话；选择执行方式后才启用相应工具。' : undefined}
        disabled={!snapshot || snapshot.running || snapshot.querying} onChange={props.onMode} /></ComposerSlot>
      <ComposerSlot name="context"><ContextIndicator context={props.context} usage={props.usage} runtime={props.contextRuntime} english={english} references={snapshot?.references}
        onRemoveReference={props.onRemoveReference} onReference={props.onReference}
        limitTokens={props.configuration?.providers.find(provider => provider.id === props.selection?.providerId)?.models.find(model => model.id === props.selection?.model)?.contextTokens} /></ComposerSlot>
      <ComposerSlot name="voice"><ComposerVoiceInput transport={ideVoiceInput} identity={`${referenceIdentity}:${props.selection?.providerId}:${props.selection?.model}`}
        draft={props.draft} onDraft={props.onDraft} disabled={Boolean(disabled || snapshot?.running)}
        interrupted={Boolean(snapshot?.running || props.sending || props.selecting)} onConfigure={props.onConfigure} /></ComposerSlot>
      <ComposerSlot name="models"><ModelPicker configuration={props.configuration} value={props.selection}
        disabled={!snapshot || snapshot.querying || props.selecting} running={Boolean(snapshot?.running)} english={english}
        onChange={props.onModel} onConfigure={props.onConfigure} onRefresh={props.onRefreshModels} refreshing={props.refreshingModels}
        reasoning={snapshot?.reasoning} onReasoning={props.onReasoning} /></ComposerSlot>
      <ComposerSlot name="submit">
      <ActionTooltip label={snapshot?.running ? '停止当前执行' : '发送任务（Enter）'}><ComposerSendButton stopping={snapshot?.running}
        aria-label={snapshot?.running ? '停止执行' : '发送任务'}
        disabled={snapshot?.running ? false : disabled || !props.draft.trim()}
        onClick={snapshot?.running ? props.onStop : props.onSend} /></ActionTooltip></ComposerSlot>
    </ComposerToolbar>

  </ComposerSurface>;
}
