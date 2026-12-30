import { useState } from 'react';
import { FileText, ExternalLink, RefreshCw } from 'lucide-react';
import { ResponseMarkdown } from './ResponseMarkdown';
import { MarkdownResources } from './MarkdownResources';
import { TextFilePager } from './TextFilePager';
import { HtmlFilePreview } from './HtmlFilePreview';
import { ActionButton } from './ActionTooltip';
import { previewFileType, MAX_MARKDOWN_PREVIEW_BYTES } from '../api/filePreviewPresentation';
import { useMarkdownPreview } from './useMarkdownPreview';
import type { TextPageLoader } from '../api/textFilePage';
import './resource-file-preview.css';

/** 文档渲染不读取模型上下文，Office显式交给本机应用，Markdown沿用现有安全组件。 */
export function ResourceFilePreview({ path, loadPage, onOpenExternal, onOpenBrowser, loadImage, loadText }: {
  path: string; loadPage: TextPageLoader; onOpenExternal?: () => Promise<void>; loadImage?: (path: string) => Promise<string>;
  onOpenBrowser?: () => Promise<void>;
  loadText?: (path: string, request: Parameters<TextPageLoader>[0]) => ReturnType<TextPageLoader>;
}) {
  const type = previewFileType(path);
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [externalError, setExternalError] = useState(''), [opening, setOpening] = useState(false);
  const [retry, setRetry] = useState(0);
  const [htmlActions, setHtmlActions] = useState<HTMLSpanElement | null>(null);
  const { current, pending, first, go, turning } = useMarkdownPreview(path, type === 'markdown' && mode === 'preview', retry, loadPage);
  const index = current?.index ?? 0, count = current?.pages?.length ?? 0;
  const content = current?.content, tooLarge = current?.tooLarge;
  const error = (!pending && mode === 'preview' && current?.error) || externalError;
  const busy = opening || pending;
  const external = async (open = onOpenExternal) => {
    if (!open || busy) return;
    setOpening(true); setExternalError('');
    try { await open(); } catch (cause) { setExternalError(cause instanceof Error ? cause.message : '未能打开本机应用，请检查已安装程序和文件关联'); }
    finally { setOpening(false); }
  };
  return <div className="resource-file-preview">
    {(type === 'markdown' || type === 'html') && <div className="resource-preview-toolbar"><div role="group" aria-label="文档显示方式" className="cg-segments">
      <button type="button" aria-pressed={mode === 'preview'} onClick={() => { if (mode !== 'preview') { setMode('preview'); setRetry(value => value + 1); } }}>预览</button>
      <button type="button" aria-pressed={mode === 'source'} onClick={() => setMode('source')}>源码</button></div>
      <div>{type === 'html' && mode === 'preview' && <span ref={setHtmlActions} className="resource-html-actions" />}
      {type === 'html' && onOpenBrowser && <button type="button" disabled={opening} onClick={() => void external(onOpenBrowser)}><ExternalLink size={14} />本机浏览器</button>}
      {mode === 'preview' && <ActionButton aria-label="刷新文档预览" hint="仅读取当前文档，不刷新文件树" disabled={busy} onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} /></ActionButton>}</div></div>}
    {type === 'document' ? <div className="resource-document-open"><FileText size={28} /><h3>{path.split(/[\\/]/).pop()}</h3>
      <p>使用已安装的 Microsoft Office、WPS 或其他默认文档应用保留原始排版。文件不会上传在线预览服务。</p>
      <button type="button" disabled={!onOpenExternal || busy} onClick={() => void external()}><ExternalLink size={14} />用本机默认应用打开</button>
      <small>{onOpenExternal ? '若无法打开，请先安装对应程序或设置文件关联。' : '请通过 IDE 或系统文件管理器打开。'}</small></div>
      : type === 'html' && mode === 'preview' ? <HtmlFilePreview key={path + ':' + retry} actions={htmlActions} path={path} loadPage={loadPage} loadText={loadText} loadImage={loadImage} revision={retry} />
      : type !== 'markdown' || mode === 'source' || tooLarge ? <>
        {tooLarge && mode === 'preview' && <p className="task-change-note">文档超过 {MAX_MARKDOWN_PREVIEW_BYTES / 1048576} MiB，使用分页源码查看完整内容。</p>}
        <TextFilePager key={path} path={path} loadPage={loadPage} /></> : <>
        {pending && <p role="status" className="task-change-note">{turning ? '正在翻页…' : content !== undefined ? '正在刷新，仍显示上次内容…' : first ? '正在排版，先显示开头部分…' : '正在读取文档预览…'}</p>}
        {pending && first && <pre className="resource-markdown is-loading">{first}</pre>}
        {count > 1 && <nav className="resource-preview-toolbar markdown-pages" aria-label="Markdown 预览翻页">
          <button disabled={pending || index === 0} onClick={() => go(index - 1)}>上一页</button>
          <select aria-label="跳转预览页" disabled={pending} value={index} onChange={event => go(Number(event.target.value))}>
            {current?.pages?.map((_, i) => <option key={i} value={i}>第 {i + 1} / {count} 页</option>)}
          </select>
          <button disabled={pending || index + 1 === count} onClick={() => go(index + 1)}>下一页</button>
        </nav>}
        {content !== undefined && <div key={index} className="resource-markdown" role="region" aria-label="Markdown文档预览" tabIndex={0}>
          {current?.plain ? <pre className="resource-markdown is-loading">{content}</pre>
            : content.trim() ? <MarkdownResources loadImage={loadImage}><ResponseMarkdown text={content} tree={current?.tree} /></MarkdownResources>
            : <p role="status">文档为空</p>}</div>}
      </>}
    {error && <p role="alert" className="task-change-note">{error}</p>}
  </div>;
}
