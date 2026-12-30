import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Play, Square } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { loadPreviewText, prepareHtmlPreview, type HtmlPreviewAssets, type PreparedHtml } from '../api/htmlFilePreview';
import { useHtmlFileRuntime } from './useHtmlFileRuntime';
import { ActionButton } from './ActionTooltip';
import type { TextPageLoader } from '../api/textFilePage';

/** HTML预览只占当前主区，迟到读取不会覆盖切换后的文件或源码视图。 */
export function HtmlFilePreview({ path, loadPage, loadText, loadImage, revision, actions }: HtmlPreviewAssets & {
  loadPage: TextPageLoader; revision: number; actions: HTMLElement | null;
}) {
  const [result, setResult] = useState<{ key: string; error?: string } & Partial<PreparedHtml>>();
  const key = path + ':' + revision;
  const hasText = Boolean(loadText), hasImage = Boolean(loadImage);
  const read = useEffectEvent(loadPage);
  const text = useEffectEvent((path: string, request: Parameters<TextPageLoader>[0]) => loadText!(path, request));
  const image = useEffectEvent((source: string) => loadImage!(source));
  useEffect(() => {
    const controller = new AbortController();
    void loadPreviewText(request => read(request), { signal: controller.signal })
      .then(source => prepareHtmlPreview(source, { path, loadText: hasText ? (path, request) => text(path, request) : undefined,
        loadImage: hasImage ? path => image(path) : undefined, signal: controller.signal }))
      .then(value => { if (!controller.signal.aborted) setResult({ key, ...value }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : '网页预览读取失败' }); });
    return () => controller.abort();
  }, [key, path, hasText, hasImage]);
  const current = result?.key === key ? result : undefined;
  const host = useRef<HTMLDivElement>(null);
  const runtime = useHtmlFileRuntime(host, current?.interactive, path, loadText);
  return <div className="resource-html-preview">
    {current?.interactive && actions && isTauri() && createPortal(
      <ActionButton onClick={runtime.toggle} aria-label={runtime.running ? '停止预览' : '运行预览'}
        hint={runtime.running ? '关闭交互页面并返回静态预览' : '在隔离窗口执行本地脚本，仅运行可信文件'}>
        {runtime.running ? <><Square size={14} />停止</> : <><Play size={14} />运行预览</>}
      </ActionButton>, actions)}
    {current?.interactive && !isTauri() && <p className="resource-preview-notice">静态预览 · 交互内容需在浏览器中打开</p>}
    {!current && <p role="status">正在读取完整网页…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {runtime.error && <p role="alert" className="resource-preview-notice">{runtime.error}</p>}
    {current?.notices?.map(notice => <p className="resource-preview-notice" key={notice}>{notice}</p>)}
    {current?.html !== undefined && <div className="resource-html-surface" ref={host}>
      {runtime.running ? !runtime.ready && <p role="status">正在启动交互预览…</p>
        : <iframe title="HTML网页预览" sandbox="" referrerPolicy="no-referrer" srcDoc={current.html} />}
    </div>}
  </div>;
}
