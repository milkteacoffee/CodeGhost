import './reliability-status.css';
import { SettingsDisclosure } from './SettingsDisclosure';

export interface FailureUsageValue { cost: number; unknownRequests: number; retryRequests: number }
export function FailureUsageSummary({ value }: { value: FailureUsageValue }) {
  return <SettingsDisclosure className="failure-usage-summary" icon="i-refresh"
    label={`失败/重试已计价：¥${value.cost.toFixed(4)}${value.unknownRequests > 0 ? ` · ${value.unknownRequests} 次待对账` : ''}`}>
    <p>这是总费用中的子集，不额外加收；失败和后续重试同一次请求只计一次。已记录 {value.retryRequests} 次额外重试请求。
      {value.unknownRequests > 0 ? ' 部分用量或价格未知/为估算，实际消耗可能更高，不能视为免费。' : ' 费用仍以供应商账单为准。'}
      只统计本地已记录的自动重试/故障切换；手动新一轮及历史版本未标记的成功重试无法追溯拆分。</p>
  </SettingsDisclosure>;
}
