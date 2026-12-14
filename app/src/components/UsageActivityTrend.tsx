import { useId } from 'react';
import './usage-provider-trend.css';

/** 旧 CLI 只返回逐日汇总时显示真实 Token 趋势，不补造供应商分项。 */
export function UsageActivityTrend({ rows }: { rows: Array<{ key: string; inputTokens: number; outputTokens: number }> }) {
  const id = useId();
  const maximum = Math.max(1, ...rows.map(row => row.inputTokens + row.outputTokens));
  const points = rows.map((row, index) => `${20 + index / Math.max(1, rows.length - 1) * 600},${170 - (row.inputTokens + row.outputTokens) / maximum * 140}`).join(' ');
  return <section className="usage-provider-trend" aria-label="每日用量趋势"><div className="usage-heading"><h3>每日用量趋势</h3><small className="muted">近 7 天 · Tokens</small></div>
    {!rows.length ? <p className="usage-trend-empty" role="status">该时间段暂无已记录请求。</p>
      : <svg viewBox="0 0 640 200" role="img" aria-labelledby={id} className="usage-activity-chart">
        <title id={id}>{rows.map(row => `${row.key}：${(row.inputTokens + row.outputTokens).toLocaleString()} Tokens`).join('；')}</title>
        <path d="M20 170 H620" fill="none" stroke="var(--hairline)" />
        <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        {rows.map((row, index) => <circle key={row.key} cx={20 + index / Math.max(1, rows.length - 1) * 600}
          cy={170 - (row.inputTokens + row.outputTokens) / maximum * 140} r="3" fill="var(--accent)" />)}
        <text x="20" y="193" fill="var(--ink-3)" fontSize="12">{rows[0].key}</text>
        <text x="620" y="193" textAnchor="end" fill="var(--ink-3)" fontSize="12">{rows.at(-1)?.key}</text>
      </svg>}
  </section>;
}
