import { getModelRoutingConfig, type ModelRoutingConfig } from './providerConfig';

export const FAILOVER_TUNING_FIELDS = {
  targetLimit: { min: 1, max: 20, default: 5, label: '目标数上限', description: '含主选模型，限制本次调用展开的降级目标数。' },
  requestLimit: { min: 1, max: 30, default: 8, label: '请求数上限', description: '含重试与恢复探活，限制本次调用的上游请求数。' },
  attemptsPerProvider: { min: 1, max: 5, default: 3, label: '单目标尝试次数', description: '每个供应商/模型目标的最大尝试次数。' },
  accountThrottleSeconds: { min: 0, max: 120, default: 10, label: '账户限流阈值（秒）', description: 'Retry-After 超过该值时跳过该供应商的其他模型。' },
  initialCooldownMs: { min: 5_000, max: 300_000, default: 30_000, label: '初始冷却（毫秒）', description: '首次熔断的基础冷却时间。' },
  maxCooldownMs: { min: 60_000, max: 3_600_000, default: 900_000, label: '冷却上限（毫秒）', description: '恢复失败时翻倍，到达上限停止增长；不小于初始冷却。' },
  connectTimeoutMs: { min: 3_000, max: 60_000, default: 12_000, label: '建连超时（毫秒）', description: '仅限制 TCP/TLS 建连，不限制模型处理长上下文的时间。' },
  responseHeaderTimeoutMs: { min: 30_000, max: 600_000, default: 180_000, label: '响应头等待（毫秒）', description: '长上下文预处理可等待更久；仍受本轮整体时限、取消和预算约束。' },
  totalDeadlineMs: { min: 30_000, max: 600_000, default: 600_000, label: '整体时限（毫秒）', description: '每轮模型调用最多等待10分钟（可调短），包含凭据读取、探活、退避和流式响应；连续90秒无数据仍会停止，不是整个编程任务的时限。' },
} as const;

export type FailoverTuning = { -readonly [Key in keyof typeof FAILOVER_TUNING_FIELDS]: number };

export function failoverTuning(config: Pick<ModelRoutingConfig, 'advanced'> = getModelRoutingConfig()): FailoverTuning {
  const tuning = Object.fromEntries(Object.entries(FAILOVER_TUNING_FIELDS).map(([key, field]) => {
    const configured = config.advanced?.[key as keyof FailoverTuning];
    const value = typeof configured === 'number' && Number.isFinite(configured) ? Math.trunc(configured) : field.default;
    return [key, Math.max(field.min, Math.min(field.max, value))];
  })) as FailoverTuning;
  tuning.maxCooldownMs = Math.max(tuning.initialCooldownMs, tuning.maxCooldownMs);
  return tuning;
}
