import { useEffect, useMemo, useRef, useState } from 'react';
import { loadPreview, type PreviewLoad } from '../api/artifactPreview';
import { artifactActionFailure, artifactFileActions, performArtifactFileAction } from '../api/artifactOpen';
import { formatAttachmentSize } from '../api/attachments';
import type { TaskArtifact } from '../api/artifacts';
import { studioArtifacts } from '../api/generation/studio';
import type { StudioOutcome } from '../api/generation/studioController';

function StudioMediaPreview({ artifact, workspacePath }: { artifact: TaskArtifact; workspacePath: string }) {
  const [preview, setPreview] = useState<PreviewLoad>();
  useEffect(() => {
    let current = true;
    let videoUrl: string | undefined;
    void loadPreview(artifact.path!, workspacePath, artifact.generated).then(result => {
      if (result.kind === 'video' && result.content) { videoUrl = result.content; }
      if (current) { setPreview(result); }
      else if (videoUrl) { URL.revokeObjectURL(videoUrl); }
    }).catch(() => {
      if (current) { setPreview({ ok: false, kind: 'none', reason: '本地素材读取失败；原文件仍保留在保存目录。' }); }
    });
    return () => { current = false; if (videoUrl) { URL.revokeObjectURL(videoUrl); } };
  }, [artifact, workspacePath]);
  const decodeFailed = () => {
    if (preview?.kind === 'video' && preview.content) { URL.revokeObjectURL(preview.content); }
    setPreview({ ok: false, kind: 'none', reason: '当前环境无法解码此素材；原文件已保留，可使用本机应用查看。' });
  };
  return <><div className="generation-studio-preview" aria-label="素材样式预览">
    {!preview && <p className="hint" role="status">正在读取本地素材…</p>}
    {preview && !preview.ok && <p className="hint" role="status">无法预览：{preview.reason}</p>}
    {preview?.ok && preview.kind === 'image' && !preview.html && <img className="artifact-preview-image"
      src={preview.content} alt="生成图片产物" onError={decodeFailed} />}
    {preview?.ok && preview.kind === 'audio' && <audio controls preload="metadata" src={preview.content}
      aria-label="音频产物预览" onError={decodeFailed} />}
    {preview?.ok && preview.kind === 'video' && <video className="artifact-preview-video" controls
      preload="metadata" src={preview.content} aria-label="生成视频预览" onError={decodeFailed} />}
  </div><p className="hint">{preview?.notice || '只预览本机素材，不会将素材发给模型。'}</p></>;
}

export function GenerationStudioPreview({ outcome, active }: { outcome: StudioOutcome; active: boolean }) {
  const artifacts = useMemo(() => studioArtifacts(outcome.result), [outcome.result]);
  const [selected, setSelected] = useState('');
  const artifact = artifacts.find(entry => entry.id === selected) || artifacts[0];
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ identity: string; text: string }>();
  const openingRef = useRef(false);
  const identity = `${outcome.id}:${artifact?.id || ''}`;
  const identityRef = useRef(identity);
  useEffect(() => { identityRef.current = identity; }, [identity]);
  const reveal = async () => {
    if (!artifact || openingRef.current) { return; }
    const requestIdentity = identity;
    openingRef.current = true;
    setOpening(true);
    try {
      await performArtifactFileAction(artifact, outcome.workspacePath, 'reveal');
      if (identityRef.current === requestIdentity) {
        setNotice({ identity, text: '已在文件管理器中定位素材。' });
      }
    } catch {
      if (identityRef.current === requestIdentity) { setNotice({ identity, text: artifactActionFailure('reveal') }); }
    } finally { openingRef.current = false; setOpening(false); }
  };
  return <section className="generation-studio-result" aria-label="素材生成结果">
    <p className="generation-studio-result-prompt">{outcome.prompt}</p>
    <p role={outcome.result.success ? 'status' : 'alert'}>{outcome.result.error || outcome.result.result?.summary}</p>
    {outcome.result.result?.failed.map(item => <p className="generation-studio-error" key={item.path}>
      {item.path}：{item.error}
    </p>)}
    {artifacts.length > 1 && <div className="generation-studio-history" aria-label="本次生成的素材">
      {artifacts.map(entry => <button type="button" className="btn" key={entry.id}
        aria-pressed={entry.id === artifact?.id} onClick={() => setSelected(entry.id)}>{entry.title}</button>)}
    </div>}
    {artifact && <>
      {active && <StudioMediaPreview key={`${artifact.id}:${outcome.workspacePath}`} artifact={artifact}
        workspacePath={outcome.workspacePath} />}
      <div className="generation-studio-result-meta"><code>{artifact.path}</code>
        <span>{formatAttachmentSize(artifact.generated!.bytes)}</span>
        <button className="btn" type="button" disabled={opening || !artifactFileActions(artifact, outcome.workspacePath).reveal}
          onClick={() => { void reveal(); }}>打开所在目录</button>
      </div>
    </>}
    {notice?.identity === identity && <p role="status" className="hint">{notice.text}</p>}
    {outcome.result.result?.manifestPath && <details className="generation-studio-provenance">
      <summary>文件与来源记录</summary>
      <p className="hint">保存目录：{outcome.workspacePath}<br />素材清单：{outcome.result.result.manifestPath}</p>
    </details>}
  </section>;
}
