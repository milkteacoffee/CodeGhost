import { compactUsageNumber } from '../api/usagePresentation';
import './settings-foundation.css';

/** 两端共用金额、请求与 Token 的紧凑展示；未定价状态由调用处保留。 */
export function UsageSummaryMetrics({ total, day, models }: { day?: string; models?: number; total: {
  cost: number; usdCost?: number; requests: number; inputTokens: number; outputTokens: number;
  unpricedRequests?: number; estimatedRequests?: number;
} }) {
  return <div className={'usage-metrics' + (models === undefined ? '' : ' usage-metrics-four')} role="group" aria-label="用量总览">
    <div><span>{day ? '今日已花费' : '已计价花费'}</span><strong>{total.cost === 0 && !!total.unpricedRequests ? '待计价'
      : total.cost >= 10000 ? `¥${compactUsageNumber(total.cost)}` : total.cost > 0 && total.cost < 0.0001 ? '< ¥0.0001' : `¥${total.cost.toFixed(4)}`}</strong>
      {total.usdCost !== undefined && <small>USD {total.usdCost >= 10000 ? compactUsageNumber(total.usdCost) : total.usdCost.toFixed(4)}</small>}
      {day && <small className="usage-summary-date">{day} · 本地今天</small>}
      {!!total.unpricedRequests && <small>{total.unpricedRequests} 次未定价</small>}</div>
    <div><span>请求次数</span><strong>{compactUsageNumber(total.requests)}</strong>
      {!!total.estimatedRequests && <small>{total.estimatedRequests} 次用量估算</small>}</div>
    <div><span>Token 用量</span><strong>{compactUsageNumber(total.inputTokens + total.outputTokens)}</strong>
      <small className="usage-token-split">输入 {compactUsageNumber(total.inputTokens)} · 输出 {compactUsageNumber(total.outputTokens)}</small></div>
    {models !== undefined && <div><span>活跃模型</span><strong>{compactUsageNumber(models)}</strong><small>{day ? '今日有请求的模型' : '有请求的模型'}</small></div>}
  </div>;
}
