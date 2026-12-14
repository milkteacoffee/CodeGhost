import { useEffect, useEffectEvent, useState } from 'react';
import { loadPreviewText, prepareHtmlPreview, type HtmlPreviewAssets } from '../api/htmlFilePreview';
import type { TextPageLoader } from '../api/textFilePage';

/** HTML预览只占当前主区，迟到读取不会覆盖切换后的文件或源码视图。 */
export function HtmlFilePreview({ path, loadPage, loadText, loadImage, revision }: HtmlPreviewAssets & {
  loadPage: TextPageLoader; revision: number;
}) {
  const [result, setResult] = useState<{ key: string; html?: string; notices?: string[]; error?: string }>();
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
  return <div className="resource-html-preview">
    <p className="resource-preview-notice">隔离预览 · 脚本与联网已关闭。交互页面可用本机浏览器打开。</p>
    {!current && <p role="status">正在读取完整网页…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {current?.notices?.map(notice => <p className="resource-preview-notice" key={notice}>{notice}</p>)}
    {current?.html !== undefined && <iframe title="HTML网页预览" sandbox="" referrerPolicy="no-referrer" srcDoc={current.html} />}
  </div>;
}
