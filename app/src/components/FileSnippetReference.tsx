import { useEffect, useRef, useState } from 'react';
import { Copy, Quote, Sparkles } from 'lucide-react';
import { FILE_SNIPPET_REFERENCE_EVENT, MAX_FILE_SNIPPET_CHARACTERS, type FileSnippetReference } from '../api/fileSnippetReference';
import { resolveLocalReferencePath } from '../api/localFileBrowser';
import { ContextMenu, type ContextMenuPosition } from './ContextMenu';

/** 仅收集预览代码的选区，行号栏、按钮与相邻对话均不能混入引用。 */
function selectedSnippet(root: HTMLElement, path: string, binding: string): FileSnippetReference | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (selection.rangeCount !== 1) return;
  const parent = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const source = parent?.closest<HTMLElement>('.cg-code-source, .task-diff-code');
  if (!source || source.closest('[hidden]') || !root.contains(source)
    || !source.contains(range.startContainer) || !source.contains(range.endContainer)) return;
  const pieces: string[] = [];
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const column = start?.closest<HTMLElement>('[data-row]')?.dataset.side;
  if (source.querySelector('.review-lines[data-split="true"]') && !column) return;
  for (const code of source.querySelectorAll('code')) {
    if (!range.intersectsNode(code)) continue;
    if (column && code.closest<HTMLElement>('[data-row]')?.dataset.side !== column) continue;
    const clipped = range.cloneRange();
    const full = document.createRange(); full.selectNodeContents(code);
    if (clipped.compareBoundaryPoints(Range.START_TO_START, full) < 0) clipped.setStart(full.startContainer, full.startOffset);
    if (clipped.compareBoundaryPoints(Range.END_TO_END, full) > 0) clipped.setEnd(full.endContainer, full.endOffset);
    pieces.push(clipped.toString());
  }
  const text = pieces.join('\n');
  if (!text.trim()) return;
  const page = source.closest<HTMLElement>('[data-preview-page]');
  const prefix = range.cloneRange(); prefix.selectNodeContents(source); prefix.setEnd(range.startContainer, range.startOffset);
  const startLine = prefix.toString().split('\n').length;
  const side = source.closest<HTMLElement>('[data-preview-side]')?.dataset.previewSide;
  return { binding, path, text, side: source.matches('.task-diff-code') ? 'diff' : side === 'before' ? 'before' : 'current',
    startLine, endLine: startLine + text.replace(/\n$/, '').split('\n').length - 1,
    ...(page ? { page: Number(page.dataset.previewPage), offset: Number(page.dataset.previewOffset), revision: page.dataset.previewRevision } : {}) };
}

/** 引用绑定打开预览时的输入归属；没有匹配的可编辑输入时明确失败。 */
export function FileSnippetReferenceButton({ path, sourceRoot = '', compact = false, onReferenced }: {
  path: string; sourceRoot?: string; compact?: boolean; onReferenced: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [binding] = useState(() => typeof document === 'undefined' ? ''
    : document.querySelector<HTMLElement>('[data-file-composer]')?.dataset.fileComposer ?? '');
  const [selected, setSelected] = useState<FileSnippetReference>();
  const [notice, setNotice] = useState('');
  const [menu, setMenu] = useState<{ position: ContextMenuPosition; reference: FileSnippetReference; source: Element }>();
  const reference = (snippet: FileSnippetReference) => {
    const detail = { ...snippet };
    window.dispatchEvent(new CustomEvent(FILE_SNIPPET_REFERENCE_EVENT, { detail }));
    if (!detail.accepted) { setNotice('当前对话已变化或不可编辑，请重新打开文件后引用'); return; }
    setNotice('已加入输入框，尚未发送'); onReferenced();
  };
  useEffect(() => {
    const root = button.current?.closest<HTMLElement>('.cg-file-dialog');
    if (!root) { return; }
    const update = () => {
      setSelected(selectedSnippet(root, resolveLocalReferencePath(path, sourceRoot), binding));
    };
    const openMenu = (event: MouseEvent | KeyboardEvent) => {
      const keyboard = event instanceof KeyboardEvent;
      if (keyboard && event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) { return; }
      const snippet = selectedSnippet(root, resolveLocalReferencePath(path, sourceRoot), binding);
      const source = (event.target instanceof Element ? event.target : null)?.closest('.cg-code-view, .task-diff-code');
      if (!snippet || !source || !root.contains(source)) { return; }
      const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
      event.preventDefault(); event.stopPropagation();
      setMenu({ reference: snippet, source, position: keyboard
        ? { x: rect?.left ?? 0, y: rect?.bottom ?? 0 } : { x: event.clientX, y: event.clientY } });
    };
    document.addEventListener('selectionchange', update);
    root.addEventListener('contextmenu', openMenu); root.addEventListener('keydown', openMenu);
    return () => {
      document.removeEventListener('selectionchange', update);
      root.removeEventListener('contextmenu', openMenu); root.removeEventListener('keydown', openMenu);
    };
  }, [path, sourceRoot, binding]);
  const oversized = Boolean(selected && selected.text.length > MAX_FILE_SNIPPET_CHARACTERS);
  return <div className="cg-file-snippet-tools" data-compact={compact}><button ref={button} type="button"
    aria-label="引用所选代码" title="选中代码后引用到输入框" disabled={!selected || oversized}
    onPointerDown={event => event.preventDefault()} onClick={() => {
      if (!selected) return;
      reference(selected);
    }}><Quote size={13} /><span>引用所选代码</span></button>
    <span role="status" data-notice={Boolean(notice || oversized)}>{notice || (oversized ? '片段过长，请缩小选区' : '选中代码可引用到输入框')}</span>
    <ContextMenu label="代码选区操作" position={menu?.position ?? null} onClose={() => setMenu(undefined)}>
      <button type="button" role="menuitem" disabled={!menu || menu.reference.text.length > MAX_FILE_SNIPPET_CHARACTERS}
        onClick={() => {
          if (!menu) { return; }
          if (!menu.source.isConnected || menu.source.closest('[hidden]')) { setNotice('文件内容已变化，请重新选择代码'); }
          else { reference(menu.reference); }
          setMenu(undefined);
        }}><Sparkles size={14} />引用到 CodeGhost 对话</button>
      <button type="button" role="menuitem" onClick={() => {
        if (menu) { void navigator.clipboard.writeText(menu.reference.text).catch(() => setNotice('复制失败，请使用Ctrl+C')); }
        setMenu(undefined);
      }}><Copy size={14} />复制所选代码</button>
      {menu && menu.reference.text.length > MAX_FILE_SNIPPET_CHARACTERS && <p>片段过长，请缩小选区</p>}
    </ContextMenu></div>;
}
