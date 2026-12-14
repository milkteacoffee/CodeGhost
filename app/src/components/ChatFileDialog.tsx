import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X, Copy, Maximize2, Minimize2, ExternalLink, ChevronRight } from 'lucide-react';
import { FileIcon } from './FileIcon';
import { FileLanguageControlHost } from './FileLanguageSelector';
import { ActionButton } from './ActionTooltip';
import { FileSnippetReferenceButton } from './FileSnippetReference';
import { FilePreviewNavigation, type PreviewNavigation } from './FilePreviewNavigation';
import { previewClipboardContent } from '../api/previewClipboard';
import { copyMessageContent } from '../api/messageClipboard';
import './chat-file-dialog.css';

const PREVIEW_OPENED_EVENT = 'codeghost:file-preview-opened';

function usePreviewReplacement(onClose: () => void) {
  const identity = useRef(Symbol('file-preview'));
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const opened = (event: Event) => { if ((event as CustomEvent<symbol>).detail !== identity.current) close(); };
    window.dispatchEvent(new CustomEvent(PREVIEW_OPENED_EVENT, { detail: identity.current }));
    window.addEventListener(PREVIEW_OPENED_EVENT, opened);
    return () => window.removeEventListener(PREVIEW_OPENED_EVENT, opened);
  }, []);
}

function usePreviewFocus() {
  const region = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const current = region.current;
    current?.focus({ preventScroll: true });
    return () => {
      if (current?.contains(document.activeElement) && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);
  return region;
}

/** 非模态预览不锁定页面滚动；新预览替换旧预览，读取与差异仍由原调用方提供。 */
export function ChatFileDialog({ path, sourceRoot, navigation, onOpenFile, onClose, children }: {
  path: string; sourceRoot?: string; navigation?: PreviewNavigation; onOpenFile?: () => Promise<unknown>;
  onClose: () => void; children: ReactNode;
}) {
  const [notice, setNotice] = useState('');
  const [acting, setActing] = useState(false);
  const action = useRef(0);
  const [focused, setFocused] = useState(false);
  const [languageTarget, setLanguageTarget] = useState<HTMLElement | null>(null);
  const host = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('[data-file-preview-dock]');
  const region = usePreviewFocus();
  usePreviewReplacement(onClose);
  useEffect(() => {
    setNotice(''); setActing(false); action.current++;
  }, [path, sourceRoot]);
  const perform = async (operation: () => Promise<string>) => {
    const attempt = ++action.current; setActing(true); setNotice('');
    try {
      const message = await operation();
      if (attempt === action.current && region.current?.isConnected) { setNotice(message); }
    } catch (cause) {
      if (attempt === action.current && region.current?.isConnected) { setNotice(cause instanceof Error ? cause.message : '文件操作未完成，请重试'); }
    } finally { if (attempt === action.current && region.current?.isConnected) { setActing(false); } }
  };
  const toolbar = <>
    <div className="cg-file-breadcrumb-bar">
      <nav className="cg-file-dialog-path" aria-label="文件路径" title={path}>
        {path.split(/[\\/]/).filter(Boolean).map((part, index) => <span key={index}>
          {index > 0 && <ChevronRight size={11} aria-hidden="true" />}
          {index === path.split(/[\\/]/).filter(Boolean).length - 1 && <FileIcon filename={path} size={13} />}{part}
        </span>)}
      </nav>
      <div className="cg-file-editor-actions">
        <FileSnippetReferenceButton compact key={JSON.stringify([path, sourceRoot])} path={path} sourceRoot={sourceRoot}
          onReferenced={() => setFocused(false)} />
        <ActionButton aria-label="在编辑器中打开" hint={onOpenFile ? '交给 IDE 或选择本机编辑器' : '当前宿主未提供打开编辑器能力'}
          disabled={!onOpenFile || acting} onClick={() => void perform(async () => {
            const result = await onOpenFile!();
            return result === 'cancelled' ? '已取消选择编辑器' : '已交给本机编辑器';
          })}><ExternalLink size={14} /></ActionButton>
        <span className="cg-file-language-host" ref={setLanguageTarget} />
        <ActionButton aria-label="复制代码" hint="复制当前已显示的源码页或差异，不含行号" disabled={acting}
          onClick={() => void perform(async () => {
            if (!region.current) { throw new Error('文件预览已关闭'); }
            const content = previewClipboardContent(region.current);
            await copyMessageContent(content.text); return content.notice;
          })}><Copy size={14} /></ActionButton>
        <ActionButton aria-label={focused ? '恢复文件与对话并排' : '专注文件'} aria-pressed={focused}
          onClick={() => setFocused(value => !value)}>{focused ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</ActionButton>
        <ActionButton aria-label="关闭文件预览" onClick={onClose}><X size={15} /></ActionButton>
      </div>
    </div>
    {notice && <p className="review-copy-notice" role="status">{notice}</p>}
  </>;
  const preview = <section className={'cg-file-dialog' + (host ? '' : ' cg-file-dialog-inline')} ref={region}
    role="region" aria-label="文件预览" tabIndex={-1} data-focused={focused} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement).closest('[role="dialog"], [role="menu"]')) {
        event.preventDefault(); onClose();
      }
    }}>
      <FilePreviewNavigation path={path} onClose={onClose} toolbar={toolbar}
        navigation={host?.closest('#right-files-view')
          ? { ...navigation, items: navigation?.items ?? [{ path }], externalTree: true }
          : navigation ?? { items: [{ path }], externalTree: true }}><FileLanguageControlHost.Provider value={{ path, target: languageTarget }}>
            {children}</FileLanguageControlHost.Provider></FilePreviewNavigation>
    </section>;
  if (typeof document === 'undefined') return null;
  const target = host ?? document.getElementById('app') ?? document.body;
  if (!target) return null;
  return createPortal(host ? preview : <aside className="cg-file-preview-fallback">{preview}</aside>, target);
}
