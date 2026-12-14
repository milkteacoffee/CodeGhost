import { useId, useState, type ReactNode } from 'react';
import { CircleHelp } from 'lucide-react';
import { usageActivity, usageModelPath, USAGE_SERIES_COLORS, type ActivityMode, type UsageDashboardData } from '../api/usageDashboard';
import { compactUsageNumber } from '../api/usagePresentation';
import { SegmentedControl } from './SegmentedControl';
import { SettingsDisclosure } from './SettingsDisclosure';
import { UsageSummaryMetrics } from './UsageSummaryMetrics';
import { Tooltip } from './Tooltip';
import './usage-dashboard.css';

/** 同一数据合同渲染桌面及 IDE 用量；数字未知与读取失败由宿主显式处理。 */
export function UsageDashboard({ data, controls }: { data: UsageDashboardData; controls?: ReactNode }) {
  const [mode, setMode] = useState<ActivityMode>('daily');
  const [selected, setSelected] = useState('');
  const id = useId().replaceAll(':', '');
  const cells = usageActivity(data.activity, mode);
  const maximum = Math.max(1, ...cells.map(cell => cell.tokens));
  const chartMaximum = Math.max(1, ...data.models.flatMap(model => model.points));
  const selectedIndex = data.dates.includes(selected) ? data.dates.indexOf(selected) : data.dates.length - 1;
  const totalTokens = data.total.inputTokens + data.total.outputTokens;
  return <div className="usage-dashboard" aria-label="使用统计控制台" data-days={data.days}>
    <UsageSummaryMetrics total={data.today.total} day={data.today.day} models={data.today.models} />
    <section className="settings-console-card usage-activity-card" aria-label="Token 活动">
      <header className="settings-console-card-head"><h2>Token 活动</h2><SegmentedControl label="活动聚合" value={mode} onChange={setMode}
        options={[{ value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' }, { value: 'cumulative', label: '累计' }]} /></header>
      <div className="usage-heatmap" data-mode={mode}>{cells.map(cell => <Tooltip key={cell.from} label={cell.from === cell.to ? cell.from : `${cell.from} — ${cell.to}`}
        description={`${mode === 'cumulative' ? '窗口内累计 ' : ''}${cell.tokens.toLocaleString()} Tokens`}>
        <button type="button" aria-label={`${cell.from}${cell.from !== cell.to ? ' 至 ' + cell.to : ''}：${cell.tokens.toLocaleString()} Tokens`}
          className={'usage-heat-cell' + (selected === cell.to ? ' is-selected' : '')} onClick={() => setSelected(cell.to)}
          style={{ '--activity-opacity': cell.tokens ? .2 + .8 * cell.tokens / maximum : .06 } as React.CSSProperties} />
      </Tooltip>)}</div>
      <footer className="usage-chart-footer"><span>{[...new Set(data.activity.dates.map(day => day.slice(0, 7)))].join(' · ')}</span><span>少 <i className="usage-heat-key" /> 多</span></footer>
      <p className="usage-chart-note">活动保留近 {data.activity.dates.length} 天，累计从 {data.activity.dates[0]} 开始。过期 {data.expiredRequests} 次 · 容量淘汰 {data.omittedRequests} 次。</p>
    </section>
    <section className="settings-console-card usage-model-trend" aria-label="每日 Token 趋势">
      <header className="settings-console-card-head"><h2>每日 Token 趋势</h2><div className="usage-dashboard-controls">{controls}
        <Tooltip label="用量统计说明" description="本地统计包含失败、取消与重试。未定价不等于免费，实际费用以供应商账单为准。"><button type="button" className="usage-help" aria-label="用量统计说明"><CircleHelp size={16} /></button></Tooltip>
      </div></header>
      <ul className="usage-model-legend">{data.models.map((model, index) => <li key={model.key}><i style={{ background: USAGE_SERIES_COLORS[index] }} /><Tooltip label={model.name} description={model.provider}><span>{model.name}</span></Tooltip></li>)}</ul>
      {data.total.requests ? <>
        <svg viewBox="0 0 720 236" className="usage-model-chart" role="img" aria-label={`近 ${data.days} 天模型 Token 趋势，详细数值见下方数据表`}>
          <defs>{data.models.map((model, index) => <linearGradient id={`${id}-${model.key}`} key={model.key} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={USAGE_SERIES_COLORS[index]} stopOpacity=".16" /><stop offset="100%" stopColor={USAGE_SERIES_COLORS[index]} stopOpacity="0" /></linearGradient>)}</defs>
          {[0, .5, 1].map(ratio => <g key={ratio}><line x1="52" x2="704" y1={204 - ratio * 188} y2={204 - ratio * 188} className="usage-chart-grid" /><text x="44" y={208 - ratio * 188} textAnchor="end">{compactUsageNumber(chartMaximum * ratio)}</text></g>)}
          {data.models.map((model, index) => <g key={model.key}><path d={usageModelPath(model.points, chartMaximum, true)} fill={`url(#${id}-${model.key})`} /><path d={usageModelPath(model.points, chartMaximum)} fill="none" stroke={USAGE_SERIES_COLORS[index]} strokeWidth="2" vectorEffect="non-scaling-stroke" /></g>)}
          {[0, Math.floor((data.dates.length - 1) / 2), data.dates.length - 1].filter((value, index, all) => all.indexOf(value) === index).map((index, position) => <text key={index} x={52 + index / Math.max(1, data.dates.length - 1) * 652} y="230" textAnchor={position === 0 ? 'start' : position === 2 ? 'end' : 'middle'}>{data.dates[index]?.slice(5)}</text>)}
        </svg>
        <footer className="usage-chart-footer"><span>模型按 Token 排序 · 最多六项，其余合并</span><span>{data.dates[selectedIndex]} · {compactUsageNumber(data.tokens[selectedIndex] ?? 0)} Tokens</span></footer>
      </> : <p className="settings-console-empty">该时间段暂无已记录请求。</p>}
      <SettingsDisclosure label="查看趋势数据" icon="i-doc"><div className="settings-console-table-scroll" role="region" aria-label="模型逐日用量" tabIndex={0}><table className="settings-console-table"><thead><tr><th>日期</th>{data.models.map(model => <th key={model.key}>{model.name} · {model.provider}</th>)}<th>合计</th></tr></thead><tbody>{data.dates.map((day, index) => <tr key={day}><th scope="row">{day}</th>{data.models.map(model => <td key={model.key}>{model.points[index].toLocaleString()}</td>)}<td>{data.tokens[index].toLocaleString()}</td></tr>)}</tbody></table></div></SettingsDisclosure>
    </section>
    <section className="settings-console-card" aria-label="模型用量分布"><header className="settings-console-card-head"><h2>模型用量分布</h2><span>近 {data.days} 天 · Tokens</span></header>
      {totalTokens ? <div className="usage-model-distribution"><div className="usage-model-ring"><svg viewBox="0 0 200 200" role="img" aria-label={`合计 ${totalTokens.toLocaleString()} Tokens`}><circle cx="100" cy="100" r="76" fill="none" stroke="var(--hairline)" strokeWidth="18" />
        {data.models.filter(model => model.tokens > 0).map(model => { const index = data.models.indexOf(model); const fraction = model.tokens / totalTokens; const start = data.models.slice(0, index).reduce((sum, previous) => sum + previous.tokens / totalTokens * 100, 0);
          return <circle key={model.key} cx="100" cy="100" r="76" fill="none" pathLength="100" stroke={USAGE_SERIES_COLORS[index]} strokeWidth="18" strokeDasharray={`${fraction * 100} ${100 - fraction * 100}`} strokeDashoffset={-start} transform="rotate(-90 100 100)" />; })}</svg>
        <div><strong>{compactUsageNumber(totalTokens)}</strong><small>Tokens</small></div></div>
        <ul className="usage-model-shares">{data.models.map((model, index) => <li key={model.key}><i style={{ background: USAGE_SERIES_COLORS[index] }} /><span><Tooltip label={model.name} description={model.provider}><strong>{model.name}</strong></Tooltip><small>{model.provider || '其他模型汇总'}</small></span><b>{(model.tokens / totalTokens * 100).toFixed(1)}%</b><span>{compactUsageNumber(model.tokens)}</span></li>)}</ul>
      </div> : <p className="settings-console-empty">暂无已记录 Token；零 Token 的请求仍计入请求次数。</p>}
    </section>
  </div>;
}
