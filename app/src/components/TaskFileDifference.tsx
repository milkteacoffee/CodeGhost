import { useEffect, useMemo, useRef, useState } from 'react';
import { buildTaskDiffRows, type TaskFileChange } from '../api/taskChanges';
import { ReviewLines } from './GitDiffLines';
import type { NumberedDiffLine } from '../lib/diffLines';

/** IDE列表只传元数据；真正悬停或打开文件时才按需读取差异，缺失正文不能冒充空差异。 */
export function FileDifference({ file, loadFile }: { file: TaskFileChange; loadFile?: (path: string) => Promise<TaskFileChange> }) {
  const loader = useRef(loadFile); loader.current = loadFile;
  const [loaded, setLoaded] = useState<{ source: TaskFileChange; value?: TaskFileChange; error?: string }>();
  const needsText = file.status !== 'unavailable' && (file.before === undefined || file.after === undefined);
  useEffect(() => {
    if (!needsText || !loader.current) return;
    let cancelled = false;
    void loader.current(file.path).then(value => {
      if (value.path !== file.path || value.status !== 'unavailable' && (value.before === undefined || value.after === undefined)) {
        throw new Error('差异内容回执无效，请刷新');
      }
      if (!cancelled) setLoaded({ source: file, value });
    }).catch(cause => { if (!cancelled) setLoaded({ source: file, error: cause instanceof Error ? cause.message : '差异读取失败' }); });
    return () => { cancelled = true; };
  }, [file, needsText]);
  const response = loaded?.source === file ? loaded : undefined;
  const shown = response?.value ?? file;
  const diff = useMemo(() => buildTaskDiffRows(shown.before, shown.after), [shown.before, shown.after]);
  const rows = useMemo(() => diff.rows.map((row): NumberedDiffLine => ({
    kind: row.kind === 'context' ? 'ctx' : row.kind, text: row.text,
    oldLine: row.beforeLine ?? null, newLine: row.afterLine ?? null,
  })), [diff.rows]);
  if (response?.error) return <p className="task-change-note" role="alert">{response.error}；可切换“当前文件”或“修改前文件”分段查看。</p>;
  if (needsText && !response?.value) return <p className="task-change-note" role="status">{loadFile ? '正在读取所选文件差异…' : '正文尚未加载，请打开文件查看。'}</p>;
  if (shown.status === 'unavailable') return <div className="task-change-unavailable" role="status">{shown.reason || '未记录可比较的文本内容。'}；可切换文件页查看正文，部分比较不会启用批量操作。</div>;
  return <>
    {(shown.truncated || diff.truncated) && <p className="task-change-note" role="status">{shown.reason || '差异计算有界，可切换文件页继续查看完整正文。'}</p>}
    <div className="task-diff-code" role="region" aria-label={`${shown.path} 的代码差异`} tabIndex={0}>
      {rows.length ? <ReviewLines key={shown.path} rows={rows} path={shown.path} /> : <p className="task-change-note">{diff.truncated ? '差异超出展示范围，请切换文件页查看。' : '只有文件存在状态或末尾换行发生变化。'}</p>}
    </div>
  </>;
}
