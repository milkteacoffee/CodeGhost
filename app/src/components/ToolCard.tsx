// ══════════════════════════════════════════════════
// 工具调用卡：实时显示 Agent 正在读 / 改哪些文件
// ══════════════════════════════════════════════════
import { useState } from 'react';
import type { ToolRow } from '../data/types';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

interface Props {
  rows: ToolRow[];
  /** Agent 仍在执行，卡片会继续增长 */
  live?: boolean;
}

/** 超过这个条数时折叠，只保留最后的若干条 */
const COLLAPSE_THRESHOLD = 8;
const COLLAPSE_KEEP = 6;

function RowIcon({ icon }: { icon: ToolRow['icon'] }) {
  if (icon === 'read') return <I name="i-doc" size={13} />;
  if (icon === 'add') return <I name="i-plus" size={13} className="c-accent" />;
  return <I name="i-edit" size={13} className="c-think" />;
}

export function ToolCard({ rows, live = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = rows.length > COLLAPSE_THRESHOLD;
  const collapsed = collapsible && !expanded;
  const visible = collapsed ? rows.slice(-COLLAPSE_KEEP) : rows;
  const hidden = rows.length - visible.length;

  const mutated = rows.filter((r) => r.icon === 'add' || r.icon === 'edit').length;
  const summary = mutated > 0 ? `${rows.length} 次工具调用，其中 ${mutated} 次改动` : `${rows.length} 次工具调用`;

  return (
    <div className={`card tool-card ${live ? 'live' : ''}`}>
      <div className="tool-head">
        {live ? (
          <span className="tool-live"><i className="dot" /></span>
        ) : (
          <I name="i-check" size={12} className="c-ok" />
        )}
        <span className="tool-summary">{live ? '正在执行…' : summary}</span>
        <div className="flex-sp" />
        {collapsible && (
          <Tooltip label={collapsed ? '展开全部工具记录' : '收起工具记录'} description={collapsed ? `显示本轮全部 ${rows.length} 项工具调用。` : '只保留最近几项工具调用，减少会话占用空间。'} placement="top">
            <button className="tool-toggle" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
              {collapsed ? `展开全部 ${rows.length} 项` : '收起'}
            </button>
          </Tooltip>
        )}
      </div>

      {collapsed && hidden > 0 && <div className="tool-more">此前还有 {hidden} 项</div>}

      <div className="tool-rows">
        {visible.map((r, i) => (
          <div key={i} className={`tool-row ${r.icon}`}>
            <RowIcon icon={r.icon} />
            {r.text && <span className="tool-name">{r.text}</span>}
            {(r.path || r.add || r.del) && (
              <span className="grow">
                {r.path && <span className="tool-path">{r.path}</span>}
                {r.add && <span className="delta-add">{r.add}</span>}
                {r.del && <span className="delta-del">{r.del}</span>}
              </span>
            )}
          </div>
        ))}
      </div>

      {live && (
        <Tooltip label="实时执行中" description="Agent 每调用一个工具就会在这里追加一行；涉及改动的操作会先等你确认。" placement="top">
          <div className="tool-live-hint"><i className="dot" /><span>等待下一个工具调用…</span></div>
        </Tooltip>
      )}
    </div>
  );
}
