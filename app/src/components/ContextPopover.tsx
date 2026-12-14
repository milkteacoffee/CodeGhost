import type { CSSProperties } from 'react';
import { CONTEXT_CATEGORIES, type ContextUsage } from '../api/contextUsage';
import type { MessageUsage } from '../data/types';

const LABELS = { messages: '消息', systemTools: '系统工具', skills: '技能', systemPrompt: '系统提示词', mcpTools: 'MCP 工具', other: '其他' };
const COLORS = { messages: '#5999d9', systemTools: '#ad87d4', skills: '#47afa0', systemPrompt: '#d49b60', mcpTools: '#65ad7a', other: '#8b929c' };
const COUNT = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });

/** 缓存率只使用供应商回传的同轮输入分母，未知或不合法时不伪造命中率。 */
export function contextCacheRate(usage?: MessageUsage): number | undefined {
  if (!usage || usage.estimated || !Number.isSafeInteger(usage.inputTokens) || usage.inputTokens <= 0
    || !Number.isSafeInteger(usage.cacheReadTokens) || usage.cacheReadTokens! < 0 || usage.cacheReadTokens! > usage.inputTokens) return;
  return usage.cacheReadTokens! * 100 / usage.inputTokens;
}

/** 展示已有内存统计，不加载原文、不调用模型；分类比例基于本地估算合计。 */
export function ContextPopover({ snapshot, total, limit, cacheUsage, onCompact, compactReason, showCompact = true }: {
  snapshot?: ContextUsage; total?: number; limit: number; cacheUsage?: MessageUsage;
  onCompact?: () => void; compactReason?: string; showCompact?: boolean;
}) {
  const known = Number.isSafeInteger(total) && total! >= 0 && Number.isSafeInteger(limit) && limit > 0;
  const percent = known ? total! * 100 / limit : undefined;
  const rate = contextCacheRate(cacheUsage);
  return <>
    <header><strong id="context-popover-title">上下文用量</strong><span>本地估算</span></header>
    <p className="context-popover-total">{percent === undefined ? '占用暂不可用'
      : `已用 ${COUNT.format(total!)} / ${COUNT.format(limit)}（${percent.toFixed(1)}%）`}</p>
    <div className="context-popover-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, percent ?? 0)}%` }} /></div>
    <section aria-label="上下文构成">
      <h4>上下文构成 <small>按分类估算</small></h4>
      {snapshot && <div className="context-popover-segments" aria-hidden="true">{CONTEXT_CATEGORIES.map(category =>
        <i key={category} style={{ width: `${snapshot.estimatedTotal ? snapshot.categories[category] * 100 / snapshot.estimatedTotal : 0}%`, background: COLORS[category] }} />)}</div>}
      <ul>{CONTEXT_CATEGORIES.map(category => {
        const known = snapshot && !(snapshot.source === 'saved-history' && !['messages', 'other'].includes(category) && !snapshot.categories[category]);
        const share = snapshot?.estimatedTotal ? snapshot.categories[category] * 100 / snapshot.estimatedTotal : 0;
        return <li key={category} style={{ '--context-color': COLORS[category] } as CSSProperties}>
          <span><i aria-hidden="true" />{LABELS[category]}</span><span>{known ? `${share.toFixed(1)}%` : '—'}</span>
        </li>;
      })}</ul>
      {snapshot?.nativeTools && snapshot.source !== 'saved-history' && <p className="context-popover-note">原生目录 {snapshot.nativeTools.count} 项 · {COUNT.format(snapshot.nativeTools.bytes)} 字节（{snapshot.nativeTools.protocol}）；Token仍为本地估算。</p>}
      {snapshot?.toolBreakdown && <p className="context-popover-note">工具定义 {snapshot.source==='saved-history'?'未保留':COUNT.format(snapshot.toolBreakdown.definitions)} · 工具输入 {COUNT.format(snapshot.toolBreakdown.inputs)} · 工具结果 {COUNT.format(snapshot.toolBreakdown.results)}（本地估算）</p>}
      {snapshot?.cachedInputReservation&&<p className="context-popover-note">显式缓存额外预留 {COUNT.format(snapshot.cachedInputReservation)} Token，计入其他；保守保留原系统与工具估算，不代表本次命中。</p>}
      {snapshot?.pendingHistory && <p className="context-popover-note">历史尚待恢复，显示最近记录。</p>}
    </section>
    <footer>
      <div className="context-popover-cache"><span>最近回复累计输入缓存</span><strong data-known={rate !== undefined}>{rate === undefined ? '未回传' : `${rate.toFixed(1)}%`}</strong></div>
      <p className="context-popover-note">累计值可能跨请求，未记录观测覆盖；精确分请求统计见用量 → 请求对账。本地复用节省不计入供应商缓存。</p>
      {showCompact && <><button type="button" className="context-popover-compact" disabled={!onCompact || Boolean(compactReason)} onClick={onCompact}>
        整理上下文
      </button>
      <p className="context-popover-note">{compactReason || '双击进度圈也可手动整理。可能产生模型用量，摘要可能省略细节；原始聊天保留。'}</p></>}
    </footer>
  </>;
}
