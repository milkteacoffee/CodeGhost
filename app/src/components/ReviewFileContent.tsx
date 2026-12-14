import { useMemo } from 'react';
import { reviewFilePreview } from '../api/reviewFileContent';
import { ResourceFilePreview } from './ResourceFilePreview';
import { readTextFilePage } from '../api/textFilePage';

export function ReviewTextContent({ text, truncated = false }: { text: string; truncated?: boolean }) {
  const preview = useMemo(() => reviewFilePreview(text), [text]);
  return <>
    <div className="review-file-content" role="region" aria-label="文件内容" tabIndex={0}>
      {preview.lines.map((line, index) => <div className="review-content-line" key={index}><span aria-hidden="true">{index + 1}</span><code>{line || ' '}</code></div>)}
    </div>
    {(truncated || preview.truncated) && <p className="git-diff-notice" role="status">文件较大，仅展示部分内容；文件操作仍作用于整个文件。</p>}
  </>;
}

export function ReviewFileContent({ path, workspacePath, revision }: { path: string; workspacePath: string; revision: number }) {
  return <ResourceFilePreview path={path} key={workspacePath + ':' + path + ':' + revision}
    loadPage={request => readTextFilePage(workspacePath, path, request)} />;
}
