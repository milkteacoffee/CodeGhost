import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { LocalDirectory, LocalFileEntry } from '../api/localFileBrowser';

const PAGE = 80;

// Keep the mounted tree as a stable child while the query changes.
export function WorkspaceFileFilter({directory, cache, busy, onOpen, children}: {
  directory: LocalDirectory;
  cache: Record<string, LocalDirectory>;
  busy: boolean;
  onOpen: (entry: LocalFileEntry, clear: () => void) => void;
  children: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const input = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return;
    return [directory, ...Object.values(cache)].flatMap(dir => dir.entries.filter(entry =>
      !entry.directory && entry.path.toLowerCase().includes(needle)));
  }, [directory, cache, needle]);
  const update = (value: string) => { setQuery(value); setLimit(PAGE); };
  const clear = () => { update(''); input.current?.focus({preventScroll: true}); };
  return <>
    <label className="workspace-filter"><Search size={14} aria-hidden="true" />
      <input ref={input} type="search" aria-label="筛选已加载文件" placeholder="筛选已加载文件"
        value={query} onChange={event => update(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && query) {
            event.preventDefault(); event.stopPropagation(); clear();
          } else if (event.key === 'Enter' && !busy && matches?.length === 1) {
            event.preventDefault(); event.stopPropagation(); onOpen(matches[0], clear);
          }
        }} />
    </label>
    {matches && <div className="workspace-filter-results">
      <span role="status">{matches.length} 个匹配文件</span>
      {matches.slice(0,limit).map(entry => <button type="button" key={entry.path} title={entry.path}
        disabled={busy} onClick={() => onOpen(entry, clear)}>{entry.path}</button>)}
      {limit < matches.length && <button type="button" onClick={() => setLimit(value => value + PAGE)}>显示更多文件</button>}
    </div>}
    {children}
  </>;
}
