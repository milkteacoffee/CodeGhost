import type { UsageBudgetReceipt } from '../api/usageBudgetReceipt';
import { summarizeCacheSamples } from '../api/cacheTelemetry';
import './cache-observations.css';
import { LocalCacheObservations } from './LocalCacheObservations';
import { ExternalCacheObservations } from './ExternalCacheObservations';

const percentage = (value: number | undefined) => value === undefined ? '未知' : (value * 100).toFixed(1) + '%';
function metric(receipts: readonly UsageBudgetReceipt[]) {
  return summarizeCacheSamples(receipts.map(row => ({ requestId: row.requestId, cache: row.audit?.cache })));
}
function groups(receipts: readonly UsageBudgetReceipt[], kind: 'model' | 'task') {
  const grouped = new Map<string, { label: string; rows: UsageBudgetReceipt[] }>();
  for (const row of receipts) {
    const audit = row.audit;
    const label = kind === 'task' ? audit?.taskId ?? '未记录任务'
      : [audit?.providerId ?? '未知供应商', audit?.model ?? '未知模型', audit?.cache?.protocol ?? '未记录协议'].join(' / ');
    const key = JSON.stringify(kind === 'task' ? [audit?.taskId ?? null]
      : [audit?.providerId, audit?.model, audit?.cache?.protocol]);
    const group = grouped.get(key) ?? { label, rows: [] };
    group.rows.push(row); grouped.set(key, group);
  }
  return [...grouped].map(([key, value]) => ({ key, label: value.label, summary: metric(value.rows) }));
}
function CacheGroups({ receipts, kind }: { receipts: readonly UsageBudgetReceipt[]; kind: 'model' | 'task' }) {
  const rows = groups(receipts, kind);
  return <details><summary>{kind === 'model' ? '按供应商、模型与协议' : '按已记录任务'} · {rows.length} 组</summary>
    <div className="cache-observation-table"><table><thead><tr><th>范围</th><th>读取率</th><th>观测覆盖</th><th>请求数</th></tr></thead>
      <tbody>{rows.slice(0, 16).map(row => <tr key={row.key}><th scope="row">{row.label}</th>
        <td>{percentage(row.summary.rate)}</td><td>{percentage(row.summary.coverage)}</td><td>{row.summary.requests}</td></tr>)}</tbody></table></div>
    {rows.length > 16 && <p className="usage-note">显示前16组；完整保留详情可通过对账导出查看。</p>}
  </details>;
}

/** 只使用当前已加载审计回执，失败与取消请求照常参与覆盖统计。 */
export function CacheObservations({ receipts }: { receipts: readonly UsageBudgetReceipt[] }) {
  const recent = receipts.slice(0, 512), summary = metric(recent);
  return <section className="cache-observations" aria-label="请求级缓存观测">
    <p>已观测输入缓存读取率 <strong>{percentage(summary.rate)}</strong> · 读取观测覆盖 <strong>{percentage(summary.coverage)}</strong></p>
    <p className="usage-note">当前范围 {summary.requests} 个请求；可观测 {summary.observedRequests}，未知 {summary.unknownRequests}，无效 {summary.invalidRequests}。
      分母仅含同时回传总输入与缓存读取量的请求，按Token加权；零命中与未回传分开。</p>
    <p className="usage-note">仅当前筛选内最近512条可用审计详情；不代表完整历史或所有路由，任务可能跨模型。较早详情未保留时不能补算命中率。</p>
    <CacheGroups receipts={recent} kind="model"/><CacheGroups receipts={recent} kind="task"/>
    <LocalCacheObservations/>
    <ExternalCacheObservations/>
  </section>;
}
