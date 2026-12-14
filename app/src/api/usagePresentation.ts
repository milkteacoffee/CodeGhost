export function compactUsageNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  const unit = magnitude >= 1e12 ? ['T', 1e12] as const : magnitude >= 1e9 ? ['B', 1e9] as const
    : magnitude >= 1e6 ? ['M', 1e6] as const : magnitude >= 1e4 ? ['K', 1e3] as const : null;
  return unit ? `${(value / unit[1]).toFixed(1).replace(/\.0$/, '')}${unit[0]}` : value.toLocaleString('en-US');
}
