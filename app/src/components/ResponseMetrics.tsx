import { wishUsageLabel } from '../api/wish';
import { providerById } from '../data/providers';
import { formatDuration, formatTokenCount } from '../lib/displayUnits';
import { responseMetricItems, type ResponseMetricsData } from '../lib/responseMetrics';
import { Tooltip } from './Tooltip';
import './response-metrics.css';

/** 默认折叠，PC与IDE使用同一排版、单位和详细来源说明。 */
export function ResponseMetrics({ message }: { message: ResponseMetricsData }) {
  const items = responseMetricItems(message);
  if (!items.length && !message.longDevelopment && !message.usageByRoute?.length) return null;
  return <details className="task-usage">
    <summary>用量与耗时</summary>
    <div className="response-metrics" aria-label="本轮模型用量与耗时">
      {items.map(item => <Tooltip key={item.label} label={item.detail}><span tabIndex={0}>{item.label} {item.value}</span></Tooltip>)}
      {message.longDevelopment && <>
        <span>{message.longDevelopment.wish ? '许愿时限' : '持续开发目标'} {formatDuration(message.longDevelopment.targetMs)} · {message.longDevelopment.stages} 个执行阶段</span>
        {message.longDevelopment.wish && <span>许愿用量 {wishUsageLabel(message.longDevelopment.wish)}</span>}
        {message.longDevelopment.lastDevelopmentMs !== undefined && <span>最后一次开发进展在运行 {formatDuration(message.longDevelopment.lastDevelopmentMs)} 时</span>}
      </>}
      {!!message.usageByRoute?.length && <details className="usage-route-details">
        <summary>模型用量明细</summary>
        {message.usageByRoute.map((route, index) => <div key={index}>
          {route.phase === 'architect' ? '规划' : route.phase === 'compaction' ? '会话维护' : '执行'} · {providerById(route.providerId).name} · {route.model}：输入 {route.estimated ? '≈' : ''}{formatTokenCount(route.inputTokens)} / 输出 {route.estimated ? '≈' : ''}{formatTokenCount(route.outputTokens)}
        </div>)}
      </details>}
    </div>
  </details>;
}
