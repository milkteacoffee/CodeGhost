import type { Message } from '../data/types';
import { formatDuration, formatTokenCount } from './displayUnits';

export type ResponseMetricsData = Pick<Message, 'durationMs' | 'usageByRoute' | 'longDevelopment'> & {
  usage?: Partial<NonNullable<Message['usage']>>;
};
const valid = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** 双端共用累计用量和端到端时长；缺失值不补零，均速不冒充模型瞬时生成速度。 */
export function responseMetricItems(message: ResponseMetricsData) {
  const items: Array<{ label: string; value: string; detail: string }> = [];
  if (!message.usage && !valid(message.durationMs)) return items;
  const prefix = message.usage?.estimated ? '≈' : '';
  for (const [key, label] of [['inputTokens', '输入'], ['outputTokens', '输出']] as const) {
    const value = message.usage?.[key];
    items.push({ label, value: valid(value) ? prefix + formatTokenCount(value) : '—',
      detail: valid(value) ? `${value.toLocaleString('zh-CN')} tokens${message.usage?.estimated ? '（含本地估算）' : '（来源未标记）'}` : 'Token 数未知，未补为零' });
  }
  if (valid(message.durationMs)) items.push({ label: '耗时', value: formatDuration(message.durationMs), detail: '本轮端到端耗时，包含工具执行及等待时间' });
  if (valid(message.durationMs) && message.durationMs > 0 && valid(message.usage?.outputTokens)) {
    items.push({ label: '整轮均速', value: prefix + (message.usage.outputTokens / message.durationMs * 1000).toFixed(1) + ' tok/s',
      detail: '输出 Token 除以整轮耗时，包含工具和等待时间；不是模型瞬时生成速度' });
  }
  return items;
}
