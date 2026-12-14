const TOKEN_THOUSAND = 1_000;
const TOKEN_MILLION = 1_000_000;
const SECOND_MS = 1_000;
const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 86_400;

/** 按量级展示 token；悬浮原值由调用方保留，避免小回复显示成百万分之一。 */
export function formatTokenCount(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens)) return '—';
  const count = Math.max(0, Math.floor(tokens));
  if (count < TOKEN_THOUSAND) return String(count);
  const unit = count >= TOKEN_MILLION - 5 ? TOKEN_MILLION : TOKEN_THOUSAND;
  return `${Number((count / unit).toFixed(2))}${unit === TOKEN_MILLION ? 'M' : 'K'}`;
}

/** 耗时使用最多两个相邻单位，按已过去的时长取整，避免出现“1 分 60 秒”。 */
export function formatDuration(durationMs: number): string {
  const elapsed = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  if (elapsed < SECOND_MS) { return `${Math.floor(elapsed)} 毫秒`; }
  const seconds = Math.floor(elapsed / SECOND_MS);
  if (seconds < MINUTE_SECONDS) {
    return `${(Math.floor(elapsed / 100) / 10).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 秒`;
  }
  if (seconds < HOUR_SECONDS) {
    return `${Math.floor(seconds / MINUTE_SECONDS)} 分${seconds % MINUTE_SECONDS ? ` ${seconds % MINUTE_SECONDS} 秒` : ''}`;
  }
  if (seconds < DAY_SECONDS) {
    const minutes = Math.floor(seconds % HOUR_SECONDS / MINUTE_SECONDS);
    return `${Math.floor(seconds / HOUR_SECONDS)} 小时${minutes ? ` ${minutes} 分` : ''}`;
  }
  const hours = Math.floor(seconds % DAY_SECONDS / HOUR_SECONDS);
  return `${Math.floor(seconds / DAY_SECONDS)} 天${hours ? ` ${hours} 小时` : ''}`;
}
