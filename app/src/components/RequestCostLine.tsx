import type { RequestCosts } from '../api/requestCosts';
import './reliability-status.css';

export function RequestCostLine({ value, inline = false }: { value?: RequestCosts; inline?: boolean }) {
  if (!value) return <small className="failure-usage-summary">消耗待对账 · 重试次数未记录</small>;
  const summary = <>已计价消耗 ¥{value.cost.toFixed(4)} · 额外重试 {value.retryRequests} 次{value.unknownRequests > 0 ? ` · ${value.unknownRequests} 次待对账` : ''}</>;
  const detail = <p>记录 {value.requests} 次请求；其中失败/重试已计价 ¥{value.failureRetryCost.toFixed(4)}。
    {value.unknownRequests > 0 ? '有请求用量、价格未知或为估算；此金额不是最终账单，也不代表其余请求免费。' : '以供应商最终账单为准。'}
    额外重试只统计本次调用内的自动重试/故障切换，手动新一轮不回溯归类；主子任务费用存在包含关系，不应重复相加。</p>;
  return inline ? <div className="failure-usage-summary"><span>{summary}</span>{detail}</div>
    : <details className="failure-usage-summary"><summary>{summary}</summary>{detail}</details>;
}
