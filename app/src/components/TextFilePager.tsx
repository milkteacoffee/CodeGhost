import { useEffect, useRef, useState } from 'react';
import { validateTextPage, type TextFilePage, type TextPageLoader } from '../api/textFilePage';
import { ActionButton } from './ActionTooltip';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { SyntaxFileContent } from './SyntaxFileContent';
import { fileSyntaxLanguage } from '../api/syntaxLanguage';
import { FileLanguageSelector } from './FileLanguageSelector';

/** 每次只挂载一页；修订变化要求重开，旧请求不能覆盖翻页或切换后的内容。 */
export function TextFilePager(props: { loadPage: TextPageLoader; path?: string }) {
  return <TextFilePageContent key={props.path ?? ''} {...props} />;
}

function TextFilePageContent({ loadPage, path = '' }: { loadPage: TextPageLoader; path?: string }) {
  const [offsets, setOffsets] = useState([0]);
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState<TextFilePage>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [encoding, setEncoding] = useState('auto');
  const detectedEncoding = useRef<string | undefined>(undefined);
  const [detectedLanguage, setDetectedLanguage] = useState(() => fileSyntaxLanguage(path));
  const [languageOverride, setLanguageOverride] = useState('auto');
  const language = languageOverride === 'auto' ? detectedLanguage ?? '' : languageOverride === 'plaintext' ? '' : languageOverride;
  const revision = useRef<string | undefined>(undefined), loader = useRef(loadPage); loader.current = loadPage;
  const offset = offsets[index];
  useEffect(() => {
    let cancelled = false; setBusy(true); setError('');
    const request = { offset, revision: revision.current, encoding: encoding === 'auto' ? detectedEncoding.current : encoding };
    void loader.current(request).then(value => {
      if (cancelled) return;
      const result = validateTextPage(value, request); revision.current = result.revision; setPage(result);
      detectedEncoding.current = result.encoding;
      if (result.offset === 0) setDetectedLanguage(fileSyntaxLanguage(path, result.text));
    }).catch(cause => { if (!cancelled) setError(cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '文件片段读取失败'); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [offset, retry, encoding]);
  const paginated = index > 0 || (page != null && page.next !== null);
  return <div className="cg-file-pager" data-preview-page={index + 1} data-preview-offset={page?.offset}
    data-preview-revision={page?.revision}>
    <div className="cg-file-page-tools" aria-label="文件分页">
      <span>{page && (paginated ? `第 ${index + 1} 页 · 字节 ${page.offset}–${page.next ?? page.totalBytes} / ${page.totalBytes}` : `${page.totalBytes} 字节`)}</span>
      <FileLanguageSelector path={path} value={languageOverride} detected={detectedLanguage} onChange={setLanguageOverride} />
      <select aria-label="文本编码" value={encoding} onChange={event => {
        revision.current = undefined; detectedEncoding.current = undefined; setPage(undefined); setOffsets([0]); setIndex(0); setEncoding(event.target.value);
      }}>
        <option value="auto">自动{page?.encoding ? ' · ' + page.encoding : ''}</option>
        {['UTF-8', 'UTF-16LE', 'UTF-16BE', 'GB18030', 'GBK', 'Big5', 'Shift_JIS', 'windows-1252'].map(value => <option key={value} value={value}>{value}</option>)}
      </select>
      {paginated && <><ActionButton aria-label="上一页文件" disabled={busy || index === 0} onClick={() => setIndex(value => value - 1)}><ChevronLeft size={14} /></ActionButton>
      <ActionButton aria-label="下一页文件" disabled={busy || Boolean(error) || !page || page.next === null} onClick={() => {
        if (!page || page.next === null) return;
        setOffsets(old => [...old.slice(0, index + 1), page.next!]); setIndex(value => value + 1);
      }}><ChevronRight size={14} /></ActionButton></>}
      <ActionButton aria-label="重新读取文件" disabled={busy} onClick={() => {
        revision.current = undefined; detectedEncoding.current = undefined; setPage(undefined); setOffsets([0]); setIndex(0); setRetry(value => value + 1);
      }}><RefreshCw size={14} /></ActionButton>
    </div>
    {busy && <p className="task-change-note" role="status">正在读取文件片段…</p>}
    {page?.encodingGuessed && !error && <p className="task-change-note" role="status">编码推测为 GB18030；如显示不正确，可切换编码。预览不会改写源文件。</p>}
    {error ? <p className="task-change-note" role="alert">{error}</p> : !busy && page &&
      <SyntaxFileContent key={page.offset + ':' + language} path={path} text={page.text} language={language} />}
    {page && (page.next !== null || page.offset > 0) && <p className="task-change-note">分段显示，行号和语法着色以本页为准；翻页可继续查看，不会自动发送模型。</p>}
  </div>;
}
