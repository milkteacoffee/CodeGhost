import { memo, useEffect, useRef, useState } from 'react';
import { loadPreview, type PreviewLoad } from '../api/artifactPreview';
import type { TaskArtifact } from '../api/artifacts';
import './conversation-generation.css';

export const GeneratedMediaPreview = memo(function GeneratedMediaPreview({ artifact, workspacePath }: {
  artifact: TaskArtifact; workspacePath?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState<PreviewLoad>();
  useEffect(() => {
    if (!container.current || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '120px' });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setPreview(undefined);
    if (!visible || !artifact.path) { return; }
    let current = true;
    let videoUrl: string | undefined;
    void loadPreview(artifact.path, workspacePath, artifact.generated).then(result => {
      if (result.kind === 'video' && result.content) { videoUrl = result.content; }
      if (current) { setPreview(result); }
      else if (videoUrl) { URL.revokeObjectURL(videoUrl); }
    }).catch(() => {
      if (current) { setPreview({ ok: false, kind: 'none', reason: '本地素材读取失败；原文件仍保留在保存目录。' }); }
    });
    return () => { current = false; if (videoUrl) { URL.revokeObjectURL(videoUrl); } };
  }, [visible, artifact.path, artifact.generated, workspacePath]);
  const decodeFailed = () => {
    if (preview?.kind === 'video' && preview.content) { URL.revokeObjectURL(preview.content); }
    setPreview({ ok: false, kind: 'none', reason: '当前环境无法解码此素材；原文件已保留，可使用本机应用查看。' });
  };
  return <div ref={container} className="generated-inline-preview" aria-label="对话素材预览"
    style={{ minHeight: artifact.preview === 'audio' ? 76 : Math.min(460, (artifact.generated?.dimensions?.height ?? 240) + 32) }}>
    {!preview && <p className="hint" role="status">{visible ? '正在读取本地素材…' : '滚动到此处查看素材'}</p>}
    {preview && !preview.ok && <p className="hint" role="status">无法预览：{preview.reason}</p>}
    {preview?.ok && preview.kind === 'image' && !preview.html && <img loading="lazy" decoding="async"
      src={preview.content} alt="生成图片产物" onError={decodeFailed} />}
    {preview?.ok && preview.kind === 'audio' && <audio controls preload="metadata" src={preview.content}
      aria-label="音频产物预览" onError={decodeFailed} />}
    {preview?.ok && preview.kind === 'video' && <video controls preload="metadata" src={preview.content}
      aria-label="生成视频预览" onError={decodeFailed} />}
    {preview?.ok && <p className="hint">{preview.notice}</p>}
  </div>;
});
