import { useState } from 'react';
import type { VersionHistoryEntry } from '@generated/version-history';

export const VERSION_HISTORY_PAGE_SIZE = 20;

export function VersionHistory({ entries }: { entries: readonly VersionHistoryEntry[] }) {
  const [selected, setSelected] = useState(0);
  const pageCount = Math.max(1, Math.ceil(entries.length / VERSION_HISTORY_PAGE_SIZE));
  const page = Math.min(selected, pageCount - 1);
  const offset = page * VERSION_HISTORY_PAGE_SIZE;
  const visible = entries.slice(offset, offset + VERSION_HISTORY_PAGE_SIZE);
  if (!entries.length) return null;
  return <>
    <ol className="version-history" aria-label="CodeGhost 历史版本更新记录" start={offset + 1}>
      {visible.map((entry, index) => <li key={entry.version + '-' + entry.commit}
        className={offset === 0 && index === 0 ? 'latest' : ''}>
        <div className="version-rail"><i /></div>
        <div className="version-entry">
          <div className="version-meta"><strong>{entry.version}</strong><span>{entry.date}</span>
            <code>{entry.commit}</code><em>{entry.category}</em></div>
          <p>{entry.title}</p>
        </div>
      </li>)}
    </ol>
    {pageCount > 1 && <nav className="version-pagination" aria-label="历史版本分页">
      <span role="status">本页 {offset + 1}–{offset + visible.length} 条，
        第 {page + 1}/{pageCount} 页</span>
      <button type="button" className="btn" disabled={page === 0} onClick={() => setSelected(0)}>最新版本</button>
      <button type="button" className="btn" disabled={page === 0} onClick={() => setSelected(page - 1)}>上一页</button>
      <button type="button" className="btn" disabled={page === pageCount - 1} onClick={() => setSelected(page + 1)}>下一页</button>
      <button type="button" className="btn" disabled={page === pageCount - 1} onClick={() => setSelected(pageCount - 1)}>最早版本</button>
    </nav>}
  </>;
}
