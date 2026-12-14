/** 对两端圆环使用相同的有效值和警戒阈值，未知用量不冒充零。 */
export function composerContextView(total: number | undefined, limit: number | undefined) {
  const known = total !== undefined && Number.isSafeInteger(total) && total >= 0
    && limit !== undefined && Number.isSafeInteger(limit) && limit > 0;
  const ratio = known ? total / limit : undefined;
  return {
    level: ratio === undefined ? 'unknown' : ratio >= .95 ? 'critical' : ratio >= .8 ? 'warning' : 'normal',
    percent: ratio === undefined ? undefined : Math.min(100, Math.round(ratio * 100)),
  };
}
