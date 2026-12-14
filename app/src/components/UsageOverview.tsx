import { summarizeFailureUsage } from '../api/failureUsage';
import { FailureUsageSummary } from './FailureUsageSummary';
import { UsageRequestAudit } from './UsageRequestAudit';
import './interaction-polish.css';
import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { exportUsage } from '../api/usageExport';
import { readUsageLedger, type UsageLedger } from '../api/usageLedger';
import { summarizeUsage, usageLatency, type UsageDimension } from '../api/usageSummary';
import { listEndpointStats } from '../api/providerStats';
import { getProviderOverride } from '../api/providerConfig';
import { PROVIDERS } from '../data/providers';
import { UsageBudgetSettings } from './UsageBudgetSettings';
import { UsageProviderTrend } from './UsageProviderTrend';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { BoundedSelect } from './BoundedSelect';
import { I } from './Icons';
import { UsageDashboard } from './UsageDashboard';
import { usageDashboardData } from '../api/usageDashboard';
import { MODEL_OUTPUT_LABELS, MODEL_OUTPUT_TYPES } from '../api/modelOutputTypes';
import { filterUsageLedger, usageModelKey, usageModelType, type UsageFilter } from '../api/usageFilters';
import { openPersonalWorkbench } from '../api/workbenchState';

const names: Record<string, string> = { development: '开发执行', planning: '规划设计', compaction: '上下文压缩',
  memory: '记忆压缩', subagent: '子任务', review: '独立审查', generation: '多模态生成', cache: '显式缓存存储', probe: '连接探活', chat: '纯对话', enhancement: '提示词增强', companion: '精灵陪伴' };
const money = (value: number) => `¥${value.toFixed(4)}`;

export function UsageOverview({ sessions = [], onOpenSession }: {
  sessions?: readonly { id: string; archivedAt?: string }[];
  onOpenSession?: (id: string) => void;
}) {
  const [days, setDays] = useState(7);
  const [by, setBy] = useState<UsageDimension>('purpose');
  const [filter, setFilter] = useState<UsageFilter>({});
  const [, refresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const saveReport = async (format: 'json' | 'csv') => {
    if (exporting) return;
    setExporting(true);
    setExportStatus('');
    try {
      const content = exportUsage(filterUsageLedger(readUsageLedger(), filter), format, days);
      const path = await save({ title: '导出匿名用量报告（请选择新文件名）',
        defaultPath: `CodeGhost-用量-${Date.now()}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
      if (!path) return;
      await invoke('export_usage_report', { path, content });
      setExportStatus('已导出。供应商、模型和会话使用报告内匿名编号，不包含名称、标题或提示词。');
    } catch { setExportStatus('导出失败：请检查存储状态与目标权限，并选择不存在的新文件名。'); }
    finally { setExporting(false); }
  };
  const now = Date.now();
  let ledger: UsageLedger;
  let allLedger: UsageLedger;
  let summary;
  let trend;
  let expensiveSessions;
  try {
    allLedger = readUsageLedger();
    ledger = filterUsageLedger(allLedger, filter);
    summary = summarizeUsage(ledger, by, days, now);
    trend = summarizeUsage(ledger, 'day', days, now);
    expensiveSessions = summarizeUsage(ledger, 'session', days, now).rows.filter(row => row.sessionId).slice(0, 10);
  } catch {
    return <section className="set-sec" role="alert"><h3>用量统计不可用</h3><p>台账读取失败。原数据已保留，请先处理存储告警；不能将此状态当作零消耗。</p>
      <button type="button" className="btn" onClick={() => openPersonalWorkbench()}>年度回顾与节日</button></section>;
  }
  const total = summary.total;
  const modelChoices = [...new Map(filterUsageLedger(allLedger, { ...filter, modelKey: undefined }).entries.map(row => [usageModelKey(row), row])).entries()];
  const modelTypeLabel = (value: ReturnType<typeof usageModelType>) => value === 'unknown' ? '历史记录 · 类型未知' : value === 'audio-transcription' ? '音频转写' : MODEL_OUTPUT_LABELS[value];
  const latencyRows = listEndpointStats();
  const showLatency = by === 'model' || by === 'provider';
  const maximum = Math.max(...trend.rows.map(row => row.cost), 0);
  const providerNames = Object.fromEntries([...new Set(allLedger.entries.map(entry => entry.providerId))].map(id => {
    const fallback = PROVIDERS.find(provider => provider.id === id)?.name ?? id;
    try { return [id, getProviderOverride(id).displayName || fallback]; }
    catch { return [id, fallback]; }
  }));
  return <section className="usage-overview" aria-label="用量统计">
    <UsageDashboard data={usageDashboardData(ledger, days, now)} controls={<>
      <label><span className="sr-only">统计范围</span><BoundedSelect aria-label="统计范围" value={days} onChange={event => setDays(Number(event.target.value))}>
        {[7, 30, 60].map(value => <option key={value} value={value}>近 {value} 天</option>)}
      </BoundedSelect></label>
      <Tooltip label="刷新" description="重新读取本地用量记录。"><button type="button" className="btn" onClick={() => refresh(value => value + 1)}>刷新</button></Tooltip>
    </>} />
    <section className="usage-details-card" aria-label="用量明细与设置"><h3>明细与设置</h3>
    <SettingsDisclosure label="供应商用量趋势" icon="i-chart"><UsageProviderTrend ledger={ledger} days={days} now={now} providerNames={providerNames} hideProviderFilter embedded /></SettingsDisclosure>
    <SettingsDisclosure label="筛选用量" icon="i-search" summary={filter.providerId || filter.modelType || filter.modelKey ? `已选 ${[filter.providerId, filter.modelType, filter.modelKey].filter(Boolean).length} 项` : '全部记录'} className="usage-filters">
    <div className="usage-filter-bar" role="group" aria-label="用量筛选">
      <label>供应商<BoundedSelect aria-label="用量供应商筛选" value={filter.providerId ?? ''} onChange={event => setFilter(current => ({ ...current, providerId: event.target.value || undefined, modelKey: undefined }))}><option value="">全部供应商</option>{Object.entries(providerNames).map(([key, label]) => <option key={key} value={key}>{label} · {key}</option>)}</BoundedSelect></label>
      <label>模型类型<BoundedSelect aria-label="用量模型类型筛选" value={filter.modelType ?? ''} onChange={event => setFilter(current => ({ ...current, modelType: event.target.value as UsageFilter['modelType'] || undefined, modelKey: undefined }))}><option value="">全部类型</option>{MODEL_OUTPUT_TYPES.map(type => <option key={type} value={type}>{MODEL_OUTPUT_LABELS[type]}</option>)}<option value="audio-transcription">音频转写</option><option value="unknown">历史记录 · 类型未知</option></BoundedSelect></label>
      <label>具体模型<BoundedSelect aria-label="用量具体模型筛选" value={filter.modelKey ?? ''} onChange={event => setFilter(current => ({ ...current, modelKey: event.target.value || undefined }))}><option value="">全部模型</option>{modelChoices.map(([key, row]) => <option key={key} value={key}>{row.model} · {providerNames[row.providerId]} · {modelTypeLabel(usageModelType(row))}</option>)}</BoundedSelect></label>
    </div>
    <button type="button" className="btn" disabled={!filter.providerId && !filter.modelType && !filter.modelKey} onClick={() => setFilter({})}>重置筛选</button>
    <HelpDetails label="统计口径"><p>筛选同时应用于汇总、趋势、明细、排名及导出；预算覆盖全部请求。历史记录无法确认的媒体类型单列为未知。</p></HelpDetails>
    </SettingsDisclosure>
    <FailureUsageSummary value={summarizeFailureUsage(ledger, days, now)} />
    <UsageRequestAudit ledger={ledger} days={days} now={now} />
    <UsageBudgetSettings />
    <SettingsDisclosure label="用量明细" icon="i-doc" summary="用途 / 模型 / 供应商 / 会话">
    <section className="usage-breakdown" aria-label="用量明细">
    <div className="usage-heading"><h3>用量明细</h3><label className="usage-group">按<BoundedSelect aria-label="用量分组" value={by} onChange={event => setBy(event.target.value as UsageDimension)}>
      <option value="purpose">用途</option><option value="model">模型</option><option value="provider">供应商</option><option value="session">会话</option>
    </BoundedSelect>分组</label></div>
    <div className="mm-health-table-wrap" tabIndex={0} role="region" aria-label="用量分组统计">
      <table><thead><tr><th>分组</th><th>请求 / 失败</th><th>输入 / 输出 token</th><th>花费</th><th>未定价 / 估算</th>{showLatency && <th>平均延迟</th>}</tr></thead>
        <tbody>{summary.rows.map(row => <tr key={row.key}>
          <th scope="row">{by === 'purpose' ? names[row.key] : by === 'model' ? `${row.providerId} / ${row.model}` : by === 'session' ? row.sessionId ?? '未关联会话' : row.key}</th>
          <td>{row.requests} / {row.failures}</td><td>{row.inputTokens} / {row.outputTokens}</td><td>{money(row.cost)}{row.usdCost !== undefined && <small> + USD {row.usdCost.toFixed(4)}</small>}</td><td>{row.unpricedRequests} / {row.estimatedRequests}</td>
          {showLatency && <td>{(() => {
            const latency = usageLatency(latencyRows, row.providerId ?? row.key, by === 'model' ? row.model : undefined, days);
            return latency.averageMs === undefined ? '暂无延迟样本' : `${Math.round(latency.averageMs)} ms（${latency.samples} 个样本）`;
          })()}</td>}
        </tr>)}</tbody></table>
      {!summary.rows.length && <p>该时间段暂无已记录请求。</p>}
      {showLatency && <HelpDetails label="延迟口径"><p>平均延迟按健康样本加权，最多覆盖近 14 天，不是 P50 或首字耗时；包含重试与探活，与花费统计口径不同。</p></HelpDetails>}
    </div>
    </section>
    </SettingsDisclosure>
    <SettingsDisclosure label="花费最高的十个会话" icon="i-chat" className="usage-details">
    <p className="hint">仅按已计价花费排序，未关联会话的请求不参与排名。</p>
    {!expensiveSessions.length && <p>暂无关联会话的用量。</p>}
    <ol>{expensiveSessions.map(row => {
      const session = sessions.find(item => item.id === row.sessionId);
      const available = !!session && !session.archivedAt && !!onOpenSession;
      return <li key={row.key}><Tooltip
        label={available ? '打开该会话，不发送新请求' : session?.archivedAt ? '会话已归档，请先在历史中恢复' : '该会话不在当前本地会话列表中'}>
        <button disabled={!available} onClick={() => { if (available) onOpenSession?.(row.sessionId!); }}>{row.sessionId}</button>
      </Tooltip>
        {' '}{money(row.cost)} · {row.requests} 次请求 · {row.unpricedRequests} 次未定价</li>;
    })}</ol>
    </SettingsDisclosure>
    <SettingsDisclosure label="每日已计价花费" icon="i-chart" className="usage-details">
    {maximum > 0 ? <div role="img" aria-label={`近 ${days} 天每日已计价花费趋势`} style={{ display: 'flex', alignItems: 'end', gap: 3, height: 100 }}>
      {trend.rows.map(row => <div key={row.key} title={`${row.key}：${money(row.cost)}，${row.requests} 次请求，${row.unpricedRequests} 次未定价`}
        style={{ flex: 1, minWidth: 1, height: maximum ? `${Math.max(2, row.cost / maximum * 100)}%` : 2, background: 'currentColor', opacity: row.cost ? 0.8 : 0.2 }} />)}
    </div> : <div className="usage-cost-empty" role="status"><I name="i-chart" size={24} /><div><strong>{total.requests === 0 ? '暂无请求记录' : total.unpricedRequests === total.requests ? '暂无已计价花费' : '已计价花费为 ¥0'}</strong><p>{total.unpricedRequests > 0 ? `${total.unpricedRequests} 次请求未定价，不代表免费。` : '有已计价花费后将在这里显示趋势。'}</p></div></div>}
    {maximum > 0 && <p className="hint">{trend.rows[0]?.key} — {trend.rows.at(-1)?.key}；悬浮柱形查看日期及金额，未定价请求不代表免费。</p>}
    </SettingsDisclosure>
    <SettingsDisclosure label="统计说明与导出" icon="i-doc" className="usage-details">
      <button type="button" className="btn" onClick={() => openPersonalWorkbench()}>年度回顾与节日</button>
      <p>{total.failures} 次失败 · {total.cancelledRequests} 次取消 · {total.unpricedRequests} 次请求未配置单价，实际花费可能更高；{total.estimatedRequests} 次为估算用量。</p>
      <p>文本和媒体均按逐模型单价与倍率估算，非供应商账单。人民币进入预算；美元单独展示，不自动换汇，人民币金额未知的请求仍计入预算不确定性。历史过期请求 {summary.expiredRequests} 次，容量淘汰 {summary.omittedRequests} 次。</p>
      <div className="usage-export">{(['json', 'csv'] as const).map(format => <Tooltip key={format} label={`导出 ${format.toUpperCase()}`} description="保存匿名用量报告，不覆盖已有文件。">
        <button type="button" className="btn" disabled={exporting} onClick={() => void saveReport(format)}>导出 {format.toUpperCase()}</button>
      </Tooltip>)}</div>
      {exportStatus && <p role="status">{exportStatus}</p>}
    </SettingsDisclosure>
    </section>
  </section>;
}
