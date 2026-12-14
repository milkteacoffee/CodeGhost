import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../api/copyText';
import type { inspectIdeHistorySource } from '../api/ideInspection';
import { request, type Turn } from './protocol';
import { CollapsibleDetails } from '../components/CollapsibleDetails';

type SourcePage = Awaited<ReturnType<typeof inspectIdeHistorySource>>;

/** 原文每次只挂载一片；不可恢复的旧记录不伪装成完整副本。 */
export function HistorySourceDetails({ turn }: { turn: Turn }) {
  const sources = turn.historySources?.filter(source => source.truncated) ?? [];
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState<SourcePage>();
  const [offsets, setOffsets] = useState<number[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState('');
  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  // 宿主以稳定会话/修订key重挂本组件；旧请求只能失效，不向新回合写入。
  useEffect(() => invalidate, [invalidate]);
  const read = async (index: number, offset: number, previous: number[]) => {
    const source = sources.find(item => item.sourceIndex === index);
    if (!source?.sourceRecoverable || !source.sourceId || !source.sourceDigest || !turn.sessionId || !turn.revision || busy) return;
    const token = ++generation.current;
    setBusy(true); setError(''); setCopied('');
    try {
      const value = await request<SourcePage>('inspect', { operation: 'workspace', payload: {
        action: 'sessionPreview', sessionId: turn.sessionId, revision: turn.revision,
        sourceId: source.sourceId, sourceIndex: source.sourceIndex, offset,
      } });
      if (token !== generation.current) return;
      if (value.sessionId !== turn.sessionId || value.revision !== turn.revision || value.sourceId !== source.sourceId
        || value.sourceDigest !== source.sourceDigest || value.sourceIndex !== index || value.offset !== offset
        || typeof value.content !== 'string' || value.content.length > 12_000
        || !Number.isSafeInteger(value.totalChars) || value.totalChars < offset
        || value.nextOffset != null && (!Number.isSafeInteger(value.nextOffset) || value.nextOffset <= offset || value.nextOffset > value.totalChars)) {
        throw new Error('原文来源或分片已变化，请重新打开会话');
      }
      setSelected(index); setPage(value); setOffsets(previous);
    } catch (cause) {
      if (token === generation.current) { setPage(undefined); setError(cause instanceof Error ? cause.message : String(cause)); }
    } finally { if (token === generation.current) setBusy(false); }
  };
  if (!turn.truncated && !sources.length && !turn.omittedCharacters) return null;
  return <CollapsibleDetails className="development-notices" open={open} onOpenChange={value => {
    setOpen(value);
    if (!value) { generation.current++; setBusy(false); setPage(undefined); setOffsets([]); }
  }} summary="有界预览 · 查看保留原文" collapseLabel="收起保留原文">
    {open && <>
      <p className="muted">当前回合含省略内容。原文按片读取、只读且已脱敏；未持久化或已精简的部分无法恢复，不会发送给模型。</p>
      {sources.map(source => <div className="compact-actions" key={source.sourceIndex}>
        <button type="button" disabled={busy || !source.sourceRecoverable} onClick={() => void read(source.sourceIndex, 0, [])}>
          {source.sourceRecoverable ? `读取第 ${source.sourceIndex + 1} 条保留原文` : `第 ${source.sourceIndex + 1} 条无可验证来源`}
        </button>
      </div>)}
      {!sources.length && <p className="muted">较早内容仅在本地历史中保留；可从历史查阅或使用桌面版导出，未保留的片段无法补回。</p>}
      {busy && <p role="status">正在读取原文片段…</p>}
      {error && <p role="alert">{error}</p>}
      {page && <>
        <p className="muted">字符偏移 {page.offset}–{page.nextOffset ?? page.totalChars} / {page.totalChars} · {page.trust}</p>
        <pre className="history-source-content" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto' }}>{page.content}</pre>
        <div className="compact-actions">
          <button type="button" disabled={busy || !offsets.length} onClick={() => void read(selected!, offsets[offsets.length - 1], offsets.slice(0, -1))}>上一片原文</button>
          <button type="button" disabled={busy || page.nextOffset == null} onClick={() => void read(selected!, page.nextOffset!, [...offsets.slice(-63), page.offset])}>下一片原文</button>
          <button type="button" onClick={() => { void copyText(page.content).then(() => setCopied('已复制当前保留片段'), () => setCopied('复制失败，请手动选择片段')); }}>复制当前片段</button>
          <span role="status">{copied}</span>
        </div>
      </>}
    </>}
  </CollapsibleDetails>;
}
