// ══════════════════════════════════════════════════
// CodeGhost · 供应商降级策略（纯策略层）
//
// 只做决策，不做 I/O，也不读写健康状态：
// 队列怎么排、故障算谁的、预算怎么花，全部在这里定义，
// 由 chat.ts 负责按这套规则真正发请求。
//
// 与旧实现的关键区别是「两层降级」：
//   主模型 → 同供应商按模型优先级继续降级 → 才轮到下一个供应商
// 旧实现每个供应商只取队首模型，同站多模型等于没配。
// ══════════════════════════════════════════════════
import { endpointKey, type FailureKind, type ProviderFailure } from './providerHealth';
import { persistentStorage, updatePersistentItem } from './persistentKv';
import { failoverTuning } from './failoverTuning';
import type { ModelRouteTarget, ModelRoutingConfig } from './providerConfig';

/** 故障作用域：决定这次失败是「换模型」还是「换供应商」能解决。 */
export type FailureScope = 'provider' | 'model';

/** Internal opt-in snapshot: upgrade one failed request to the originally selected same-provider model. */
export interface EconomyUpgradeRoute { from: ModelRouteTarget; to: ModelRouteTarget }
export function matchesEconomyUpgrade(route: EconomyUpgradeRoute, requested: ModelRouteTarget): boolean {
  return route.from.providerId === requested.providerId && route.from.model === requested.model
    && route.to.providerId === requested.providerId && route.to.model !== requested.model
    && Boolean(route.to.model.trim());
}
export function canUpgradeEconomyFailure(failure: ProviderFailure, emitted: boolean, shortLimit: number): boolean {
  if (emitted) return false;
  if (failure.kind === 'model-missing') return true;
  return failure.kind === 'rate-limit' && failure.code === 429 && Number.isFinite(failure.retryAfter)
    && failure.retryAfter! >= 0 && failure.retryAfter! <= Math.min(10, shortLimit);
}

/** 单次模型调用最多尝试的降级目标数（含主选），防止长任务把整条队列都烧一遍。 */
export const FAILOVER_TARGET_LIMIT = 5;
/** 单次模型调用最多发出的上游请求数，兜住「重试次数 × 目标数」的乘法。 */
export const FAILOVER_REQUEST_LIMIT = 8;
/** 服务端给出的 Retry-After 超过该秒数时，按账户级节流处理，不再逐模型试探。 */
export const ACCOUNT_THROTTLE_SECONDS = 10;

/**
 * 判定故障作用域。这不是启发式猜测，而是按「换个模型能不能解决」划分：
 *
 * - `credentials` / `quota`：密钥与余额挂在账号上，换模型一定同样失败 → 供应商级。
 * - `network`：DNS、TLS、代理、超时与 5xx 发生在网关之前或网关本身 → 供应商级。
 * - `rate-limit`：短时限流常见于单模型配额，换模型有实际成功率 → 模型级；
 *   但带较长 `Retry-After` 的限流是账号级节流，继续试探只是白花钱 → 供应商级。
 * - `stream`：流中断与具体模型的输出行为相关 → 模型级（当前不会自动重放，见 recoveryDecision）。
 */
export function failureScope(failure: ProviderFailure): FailureScope {
  if (failure.kind === 'rate-limit') {
    return (failure.retryAfter ?? 0) > failoverTuning().accountThrottleSeconds ? 'provider' : 'model';
  }
  if (failure.kind === 'stream' || failure.kind === 'model-missing') return 'model';
  return 'provider';
}

export function targetKey(target: ModelRouteTarget): string {
  return endpointKey(target.providerId, target.model);
}

function uniqueText(values: readonly string[]): string[] {
  return Array.from(new Set(values.map(value => value.trim()).filter(Boolean)));
}

export interface ExpandOptions {
  /** 解析某个供应商当前的模型优先级队列（已过滤为可用模型）。 */
  modelQueue: (providerId: string) => string[];
  /** 目标数上限，默认 `FAILOVER_TARGET_LIMIT`。 */
  limit?: number;
}

/**
 * 展开降级队列。
 *
 * 顺序即优先级：主选模型永远第一，随后是同供应商的其余模型（按用户排定的模型优先级），
 * 最后才是队列里其它供应商各自的完整模型队列。
 *
 * 注意队列只表达「候选顺序」，不代表都会真的发请求：供应商级故障会在执行时
 * 把该供应商的剩余目标整体跳过（见 chat.ts 的锁定逻辑），所以这里可以放心展开完整队列。
 */
export function expandFailoverQueue(
  providerId: string,
  model: string,
  config: ModelRoutingConfig,
  options: ExpandOptions,
): ModelRouteTarget[] {
  const configuredLimit = failoverTuning(config).targetLimit;
  const limit = Math.max(1, Math.min(configuredLimit, options.limit ?? configuredLimit));
  const primaryModel = model.trim() || options.modelQueue(providerId)[0] || '';
  if (!primaryModel) return [];
  const primary: ModelRouteTarget = { providerId, model: primaryModel };
  // 未授权跨供应商时不展开队列：用户当前选择是唯一目标。
  if (!config.failoverEnabled || config.providerOrder.length < 2) return [primary];

  const order = uniqueText(
    config.providerOrder.includes(providerId)
      ? [...config.providerOrder.slice(config.providerOrder.indexOf(providerId)), ...config.providerOrder.slice(0, config.providerOrder.indexOf(providerId))]
      : [providerId, ...config.providerOrder],
  );
  const targets: ModelRouteTarget[] = [primary];
  const seen = new Set([targetKey(primary)]);
  const push = (target: ModelRouteTarget) => {
    const key = targetKey(target);
    if (seen.has(key) || targets.length >= limit) return;
    seen.add(key);
    targets.push(target);
  };
  for (const candidate of options.modelQueue(providerId)) push({ providerId, model: candidate });
  for (const candidateId of order) {
    if (candidateId === providerId) continue;
    for (const candidateModel of options.modelQueue(candidateId)) push({ providerId: candidateId, model: candidateModel });
  }
  return targets;
}

export type AttemptOutcome = 'success' | 'failed' | 'skipped';

/** 目标被跳过的原因，必须能直接展示给用户，不能只说「失败」。 */
export type SkipReason = 'cooldown' | 'model-cooldown' | 'no-key' | 'provider-locked' | 'budget' | 'model-missing-scope' | 'capability' | 'deadline' | 'probe-busy';

export interface FailoverAttempt {
  intent?: 'economy-upgrade';
  providerId: string;
  model: string;
  outcome: AttemptOutcome;
  skipReason?: SkipReason;
  kind?: FailureKind;
  code?: number;
  detail?: string;
  durationMs?: number;
  /** 该目标实际发出的上游请求数。 */
  requests: number;
}

const FAILURE_LABEL: Record<FailureKind, string> = {
  network: '网络或网关错误',
  'rate-limit': '限流',
  credentials: '凭据失效',
  quota: '额度耗尽',
  request: '请求被拒绝',
  stream: '流式响应中断',
  'model-missing': '模型不存在',
};

const SKIP_LABEL: Record<SkipReason, string> = {
  cooldown: '该供应商正在冷却',
  'model-cooldown': '该模型正在冷却',
  'no-key': '未配置密钥',
  'provider-locked': '同一供应商已判定整体不可用',
  budget: '超出本次降级预算',
  'model-missing-scope': '模型名错误，不跨供应商试探',
  capability: '该模型不支持本次请求所需能力',
  deadline: '已达到本次模型调用整体时限',
  'probe-busy': '其他窗口正在探活，本次不等待也不重复请求',
};

export interface ProviderFailoverEvent {
  from: ModelRouteTarget;
  to: ModelRouteTarget;
  reason: FailureKind | SkipReason;
  attempt: number;
  intent?: 'economy-upgrade';
}

export function formatFailoverEvent(event: ProviderFailoverEvent, nameOf: (providerId: string) => string): string {
  const reason = event.reason in FAILURE_LABEL
    ? FAILURE_LABEL[event.reason as FailureKind] : SKIP_LABEL[event.reason as SkipReason];
  const prefix = event.intent === 'economy-upgrade' ? '经济模型受控升级：正在从' : '正在从';
  return `${prefix} ${nameOf(event.from.providerId)}/${event.from.model} 切换到 ${nameOf(event.to.providerId)}/${event.to.model}（原因：${reason}）`;
}

/** 把一次调用的降级过程压成一行中文，用于错误信息与界面展示。 */
export function formatFailoverTrace(
  attempts: readonly FailoverAttempt[],
  nameOf: (providerId: string) => string = id => id,
): string {
  return attempts.map(attempt => {
    const elapsed = attempt.requests > 0 && Number.isFinite(attempt.durationMs) ? ` [${Math.round(attempt.durationMs!)} ms]` : '';
    const head = `${attempt.intent === 'economy-upgrade' ? '[经济模型受控升级] ' : ''}${nameOf(attempt.providerId)}/${attempt.model}`;
    if (attempt.outcome === 'success') return `${head} 成功${elapsed}`;
    if (attempt.outcome === 'skipped') {
      const detail = attempt.detail ? `：${attempt.detail}` : '';
      return `${head} 跳过（${SKIP_LABEL[attempt.skipReason ?? 'cooldown']}${detail}）`;
    }
    const reason = attempt.kind ? FAILURE_LABEL[attempt.kind] : '未知原因';
    const code = attempt.code ? ` ${attempt.code}` : '';
    return `${head} 失败 ${attempt.requests} 次（${reason}${code}）${elapsed}`;
  }).join(' → ');
}

/**
 * 同一供应商内部按模型健康重排：主选模型保持原位，
 * 冷却中的模型挪到该供应商队尾，让恢复中的模型先被使用。
 *
 * 只重排，不删除——否则主选模型一旦冷却就会变成「没有可用目标」，
 * 而用户其实仍然可以手动重试。
 */
export function orderByModelHealth(
  targets: readonly ModelRouteTarget[],
  isCooling: (target: ModelRouteTarget) => boolean,
): ModelRouteTarget[] {
  if (targets.length < 2) return [...targets];
  const ordered: ModelRouteTarget[] = [];
  for (let index = 0; index < targets.length;) {
    const providerId = targets[index].providerId;
    const group: ModelRouteTarget[] = [];
    while (index < targets.length && targets[index].providerId === providerId) {
      group.push(targets[index]);
      index += 1;
    }
    const [head, ...tail] = group;
    ordered.push(head, ...tail.filter(target => !isCooling(target)), ...tail.filter(target => isCooling(target)));
  }
  return ordered;
}

// ── 切换记录：让「刚才到底切了几次、为什么切」可回看 ──────────────
const TRACE_KEY = 'codeghost.failover-trace.v1';
export const MAX_TRACE_HISTORY = 50;

export interface FailoverTraceRecord {
  at: string;
  /** 用户请求的原始供应商与模型。 */
  requestedProviderId: string;
  requestedModel: string;
  /** 最终实际完成请求的供应商与模型。 */
  settledProviderId: string;
  settledModel: string;
  switched: boolean;
  summary: string;
  attempts: FailoverAttempt[];
}

export function listFailoverTraces(raw = persistentStorage.getItem(TRACE_KEY)): FailoverTraceRecord[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is FailoverTraceRecord => Boolean(item) && typeof item === 'object' && Array.isArray((item as FailoverTraceRecord).attempts)).slice(0, MAX_TRACE_HISTORY);
  } catch {
    return [];
  }
}

export function recordFailoverTrace(record: FailoverTraceRecord): FailoverTraceRecord[] {
  const value = updatePersistentItem(TRACE_KEY, raw => JSON.stringify([record, ...listFailoverTraces(raw)].slice(0, MAX_TRACE_HISTORY)));
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent?.(new CustomEvent('codeghost:failover-trace'));
  }
  return listFailoverTraces(value);
}

export function clearFailoverTraces(): void {
  updatePersistentItem(TRACE_KEY, () => null);
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent?.(new CustomEvent('codeghost:failover-trace'));
  }
}
