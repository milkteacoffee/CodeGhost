import { SettingsDisclosure } from './SettingsDisclosure';
import type { Provider } from '../data/types';
import { getConfiguredModels, getModelHealth, getProviderOverride } from '../api/providerConfig';
import { getEndpointHealth } from '../api/providerHealth';
import { listEndpointStats, summarizeEndpointStats } from '../api/providerStats';
import { getProviderConnectionName } from '../api/providerKeyGroups';

export function ProviderHealthOverview({ providers, configured }: { providers: Provider[]; configured: Record<string, boolean> }) {
  const stats = listEndpointStats();
  const targets = new Map<string, { providerId: string; name: string; model: string }>();
  for (const provider of providers) {
    if (!configured[provider.id] && !getProviderOverride(provider.id).enabled) continue;
    for (const model of getConfiguredModels(provider)) {
      targets.set(JSON.stringify([provider.id, model]), { providerId: provider.id,
        name: getProviderConnectionName(provider.id), model });
    }
  }
  for (const row of stats) {
    const key = JSON.stringify([row.providerId, row.model]);
    if (!targets.has(key)) targets.set(key, { providerId: row.providerId, model: row.model,
      name: getProviderConnectionName(row.providerId) });
  }
  return <SettingsDisclosure className="mm-health-overview" label={<>全部接入点健康总览 <small>{targets.size} 个供应商/模型</small></>}>

    <p className="hint">本地保留近 14 个自然日、最多 2048 个日桶；计数包含重试与连接探活，不含取消或跳过。P50 为最近 20 次成功请求耗时，不是首字耗时。额度为本地记录，非实时账单。</p>
    {targets.size === 0 ? <p className="hint">暂无已配置或有统计的接入点。</p> : <div className="mm-health-table-wrap" tabIndex={0} role="region" aria-label="全部接入点健康表格">
      <table><thead><tr><th scope="col">供应商 / 模型</th><th scope="col">状态</th><th scope="col">P50</th><th scope="col">近 7 日失败率</th><th scope="col">额度</th></tr></thead>
        <tbody>{[...targets.entries()].map(([key, target]) => {
          const providerHealth = getEndpointHealth(target.providerId);
          const modelHealth = getModelHealth(target.providerId, target.model);
          const health = providerHealth.status === 'closed' ? modelHealth : providerHealth;
          const observed = stats.filter(row => row.providerId === target.providerId && row.model === target.model);
          const summary = summarizeEndpointStats(observed);
          const status = health.status === 'open' ? '冷却中' : health.status === 'half-open' ? '待探活'
            : modelHealth.samples.length ? '正常' : observed.some(row => row.requests > 0) ? '可尝试' : '未观测';
          return <tr key={key}><th scope="row">{target.name}<small>{target.model || '未指定模型'}</small></th>
            <td>{status}</td><td>{modelHealth.samples.length ? `${Math.round(modelHealth.latencyP50)} ms` : '—'}</td>
            <td>{summary.failureRate === undefined ? '—' : `${(summary.failureRate * 100).toFixed(1)}%`}<small>{summary.requests} 次请求 · 切出 {summary.switchedAway} / 切入 {summary.switchedTo}</small></td>
            <td>{getProviderOverride(target.providerId).balance ?? '未设置'}</td></tr>;
        })}</tbody>
      </table>
    </div>}
  </SettingsDisclosure>;
}
