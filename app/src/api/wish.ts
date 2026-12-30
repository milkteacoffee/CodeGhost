import { formatDuration, formatTokenCount } from '../lib/displayUnits';
import type { RequestObservation } from './requestObservation';

export interface WishLimits { minutes: number; tokens: number }
export interface WishUsage { tokenLimit: number; usedTokens: number; estimated: boolean }
export type WishStop = 'time' | 'tokens' | 'insufficient';
export const DEFAULT_WISH: WishLimits = { minutes: 30, tokens: 200_000 };
export const MAX_WISH_HOURS = 7 * 24;
export const MAX_WISH_MINUTES = MAX_WISH_HOURS * 60;
export const MAX_WISH_TOKENS = 1_000_000_000;

export type WishTimeUnit = 'hours' | 'minutes';

export function validWishMinutes(minutes: number) {
  return Number.isSafeInteger(minutes) && minutes > 0 && minutes <= MAX_WISH_MINUTES;
}

export function validWishTokens(tokens: number) {
  return Number.isSafeInteger(tokens) && tokens > 0 && tokens <= MAX_WISH_TOKENS;
}

/** 保留队列和执行器原有的整分钟约定。只消除浮点乘法误差，不凑整用户的上限。 */
export function wishMinutesFromInput(text: string, unit: WishTimeUnit) {
  const amount = Number(text);
  if (unit === 'minutes') return validWishMinutes(amount) ? amount : 0;
  const minutes = Math.round(amount * 60);
  return validWishMinutes(minutes) && minutes / 60 === amount ? minutes : 0;
}

/** 不能精确表示为两位小数小时的历史时长，保留原分钟显示。 */
export function wishTimeInput(minutes: number, unit: WishTimeUnit = minutes % 3 === 0 ? 'hours' : 'minutes') {
  const text = validWishMinutes(minutes) ? String(unit === 'hours' ? minutes / 60 : minutes) : '';
  return { minutes, unit, text };
}

/** 通用耗时格式在一天以上会省略分钟。许愿的上限和剩余时间始终按总小时数显示。 */
export function formatWishDuration(ms: number) {
  if (ms < 86_400_000) return formatDuration(ms);
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  return `${hours} 小时${minutes ? ` ${minutes} 分` : ''}`;
}

export function validWishLimits(value: unknown): value is WishLimits {
  if (!value || typeof value !== 'object') return false;
  const { minutes, tokens } = value as WishLimits;
  return validWishMinutes(minutes) && validWishTokens(tokens);
}

export function wishUsageLabel(usage: WishUsage) {
  return `${usage.estimated ? '约 ' : ''}${formatTokenCount(usage.usedTokens)} / ${formatTokenCount(usage.tokenLimit)} Token`;
}

export const WISH_STOP_LABEL = {
  time: '已到开发时限',
  tokens: '已达 Token 上限',
  insufficient: '剩余 Token 不足以发起下一次请求',
} as const;

/** 每次明确发送时创建，所有模型请求共用。定时器覆盖工具、等待审批和退避。 */
export class WishRun {
  readonly durationMs: number;
  private readonly tokenLimit: number;
  private readonly start: number;
  private readonly timer: ReturnType<typeof setTimeout>;
  private used = 0;
  private estimated = false;
  private reason?: WishStop;
  private minimumRequest?: number;
  private readonly controller: AbortController;
  private readonly clock: () => number;
  constructor(limits: WishLimits, controller: AbortController, clock = () => Date.now()) {
    this.controller = controller;
    this.clock = clock;
    if (!validWishLimits(limits)) throw new Error('许愿模式的时间或 Token 预算无效');
    this.durationMs = limits.minutes * 60_000;
    this.tokenLimit = limits.tokens;
    this.start = clock();
    this.timer = setTimeout(() => this.stop('time'), this.durationMs);
  }
  dispose() { clearTimeout(this.timer); }
  get stopped() { return this.reason; }
  get shortfallHint() {
    if (this.reason !== 'insufficient' || this.minimumRequest === undefined) return '';
    const available = Math.max(0, this.tokenLimit - this.used);
    return `本次请求未发出，预计至少需要 ${this.minimumRequest.toLocaleString('zh-CN')} Token，剩余 ${available.toLocaleString('zh-CN')} Token。`;
  }
  get elapsedMs() { return Math.max(0, Math.floor(this.clock() - this.start)); }
  usage(): WishUsage { return { tokenLimit: this.tokenLimit, usedTokens: this.used, estimated: this.estimated }; }
  private stop(reason: WishStop) {
    if (this.controller.signal.aborted) return;
    this.reason = reason;
    this.controller.abort(new DOMException(WISH_STOP_LABEL[reason], 'AbortError'));
  }
  check() {
    if (this.elapsedMs >= this.durationMs) this.stop('time');
    this.controller.signal.throwIfAborted();
  }
  /** 在共享请求锁内扣除预计输入，明确下发本次输出上限。 */
  limitOutput(input: number, requested: number, minimum = 1) {
    this.check();
    const available = this.tokenLimit - this.used - input;
    if (!Number.isSafeInteger(available) || available < minimum) {
      if (Number.isSafeInteger(input + minimum)) this.minimumRequest = input + minimum;
      this.stop('insufficient');
    }
    this.controller.signal.throwIfAborted();
    return Math.min(available, requested);
  }
  /** 每个实际发出的请求只结算一次。缺少回执时保守计入本次预留。 */
  record(event: RequestObservation, input: number, output: number) {
    const usage = event.usage;
    const uncertain = !usage || usage.estimated || !usage.inputTokens;
    this.estimated ||= Boolean(uncertain);
    this.used += uncertain ? Math.max(input, usage?.inputTokens ?? 0) + Math.max(output, usage?.outputTokens ?? 0)
      : usage.inputTokens + usage.outputTokens;
    if (this.used >= this.tokenLimit) this.stop('tokens');
  }
  summary() {
    return `许愿模式 · ${formatWishDuration(this.elapsedMs)} / ${formatWishDuration(this.durationMs)} · ${wishUsageLabel(this.usage())}`;
  }
  instructions() {
    return `本轮为许愿模式。以本次用户消息中的期望目标为准，先明确可验证的验收条件，自主执行、检查、修复并复验。每次通过检查后对照目标寻找缺口，仍有缺口就继续打磨。完成时说明实际成果、验证证据和未覆盖项。仅有口头判断不能交付。使用 exec_command 并设置 verification: true 进行相关验证。最多 ${formatWishDuration(this.durationMs)}、${this.tokenLimit} Token（含输入和输出），达标即停，不凑时间、不重复通过的检查、不扩展范围。权限、禁止规则和费用限制仍有效。`;
  }
  continuation() {
    return `${this.summary()}。对照本次期望目标继续处理缺口，修复后做针对性验证。没有当前版本的有效验证回执时不能宣称达标。有实际阻碍请说明，禁止空转或重复已通过的检查。`;
  }
}
