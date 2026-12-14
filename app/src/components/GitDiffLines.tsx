import { memo, useId, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Columns2, Copy, List, MessageSquarePlus, X } from 'lucide-react';
import { numberDiffLines, type NumberedDiffLine } from '../lib/diffLines';
import { inlineDiffRows } from '../lib/inlineDiff';
import { reviewFeedback, splitReview } from '../lib/reviewLayout';
import { InlineDiffText } from './InlineDiffText';
import { Tooltip } from './Tooltip';
import './review-lines.css';

type Props = { lines: string[]; path: string; staged: boolean };

export const GitDiffLines = memo(function GitDiffLines({lines, path, staged}: Props) {
  const rows = useMemo(() => numberDiffLines(lines).map(line => ({...line,
    text: ['add','del','ctx'].includes(line.kind) ? line.text.slice(1) : line.text})), [lines]);
  return <ReviewLines rows={rows} path={path} staged={staged} />;
});

export const ReviewLines = memo(function ReviewLines({rows, path, staged}: {
  rows: NumberedDiffLine[]; path: string; staged?: boolean;
}) {
  const noteId = useId();
  const [split, setSplit] = useState(false);
  const [active, setActive] = useState<number>();
  const [notes, setNotes] = useState(new Map<number,string>());
  const [notice, setNotice] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const [change, setChange] = useState(-1);
  const model = useMemo(() => {
    return {inline: inlineDiffRows(rows), pairs: splitReview(rows),
      changes: rows.flatMap((row,i) => row.kind === 'hunk' ? [i] : []),
      added: rows.filter(row => row.kind === 'add').length, removed: rows.filter(row => row.kind === 'del').length};
  }, [rows]);
  const {changes} = model;
  const feedback = reviewFeedback(path, staged, rows, notes);
  function jump(delta: number) {
    const next = change < 0 ? (delta > 0 ? 0 : changes.length-1) : (change+delta+changes.length)%changes.length;
    setChange(next);
    root.current?.querySelector('[data-row="' + changes[next] + '"]')?.scrollIntoView({block:'center'});
  }
  const close = () => { setActive(undefined); root.current?.querySelector<HTMLButtonElement>('[data-row="' + active + '"] button')?.focus({preventScroll:true}); };
  const marked = [...notes].filter(([,value]) => value.trim()).map(([index]) => index).join(',');
  const content = useMemo(() => {
    const {inline, pairs, changes} = model;
    const noted = new Set(marked.split(','));
    const cell = (index: number | undefined, side?: 'left'|'right') => {
      if (index === undefined) return <div className="review-gap" aria-hidden="true" />;
      const line = rows[index];
      const location = line.newLine == null ? '原行 ' + line.oldLine : '新行 ' + line.newLine;
      return <div key={String(side) + index} data-row={index} className={staged === undefined ? 'task-diff-row ' + (line.kind === 'ctx' ? 'context' : line.kind) : 'dl ' + line.kind} data-side={side} data-selected={active === index || changes[change] === index}>
        {side !== 'right' && <span className="diff-line-number" aria-label={line.oldLine === null ? undefined : '原行 ' + line.oldLine}>{line.oldLine}</span>}
        {side !== 'left' && <span className="diff-line-number" aria-label={line.newLine === null ? undefined : '新行 ' + line.newLine}>{line.newLine}</span>}
        {['add','del'].includes(line.kind) ? <button className="review-pin" type="button" aria-label={'批注' + location} title={'批注' + location}
          data-noted={noted.has(String(index))} onClick={() => { setActive(index); setNotice(''); }}>
          <span aria-hidden="true">{line.kind === 'add' ? '+' : '−'}</span><MessageSquarePlus size={13}/></button>
          : <span className="sig" aria-hidden="true">{line.kind === 'hunk' ? '@' : ''}</span>}
        <code className="code"><InlineDiffText text={line.text} segments={inline[index]} /></code>
      </div>;
    };
    return split ? pairs.map((pair,index) => 'header' in pair ? cell(pair.header)
    : <div className="review-pair" key={'pair'+index}>{cell(pair.left,'left')}{cell(pair.right,'right')}</div>)
    : rows.map((_,i) => cell(i));
  }, [model, rows, split, active, change, marked, staged]);
  const selected = active === undefined ? undefined : rows[active];
  return <div className="review-lines" ref={root} data-split={split}>
    <div className="review-sticky">
      <div className="review-controls" role="group" aria-label="差异阅读方式">
        <span className="review-count" title="当前预览范围"><b>+{model.added}</b> <em>−{model.removed}</em></span>
        {([['统一视图', List], ['双栏对照', Columns2]] as const).map(([name, Icon],index) =>
          <Tooltip key={name} label={name}><button type="button" aria-label={name} aria-pressed={split === Boolean(index)}
            onClick={() => setSplit(Boolean(index))}><Icon size={15}/></button></Tooltip>)}
        {changes.length > 0 && <><button type="button" title="上一处变更" aria-label="上一处变更" onClick={()=>jump(-1)}><ArrowUp size={14}/></button>
          <output>{change < 0 ? '·' : change + 1}/{changes.length}</output>
          <button type="button" title="下一处变更" aria-label="下一处变更" onClick={()=>jump(1)}><ArrowDown size={14}/></button></>}
        {feedback && <Tooltip label="复制批注" description="只复制文件路径、行号和批注。切换文件或更新差异前请先复制。">
          <button type="button" aria-label="复制批注" onClick={async () => {
            try { await navigator.clipboard.writeText(feedback); setNotice('已复制'); }
            catch { setNotice('复制失败'); }
          }}><Copy size={14}/>{marked.split(',').length}</button></Tooltip>}
        <span role="status">{notice}</span>
      </div>
      {active !== undefined && selected && <div className="review-note">
        <label htmlFor={noteId}>{selected.newLine == null ? '原行 '+selected.oldLine : '新行 '+selected.newLine} · 临时批注（离开差异前请复制）</label>
        <button type="button" title="收起批注" aria-label="收起批注" onClick={close}><X size={14}/></button>
        <textarea id={noteId} key={active} autoFocus rows={2} maxLength={2000} value={notes.get(active) ?? ''}
          onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); close(); } }}
          onChange={event => { const updated = new Map(notes); const value = event.target.value;
            if (value) updated.set(active,value); else updated.delete(active);
            setNotes(updated); setNotice(''); }} />
      </div>}
      {split && <div className="review-pair review-labels"><span>更改前</span><span>更改后</span></div>}
    </div>
    {notice === '复制失败' && <textarea aria-label="手动复制批注" readOnly value={feedback} onFocus={event => event.target.select()} />}
    {content}
  </div>;
});
