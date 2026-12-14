// Presets are local budgets, not a claim that every model supports these limits.
export const CONTEXT_PRESETS = [
  { value: 32000, label: '32K' },
  { value: 64000, label: '64K' },
  { value: 128000, label: '128K' },
  { value: 200000, label: '200K' },
  { value: 256000, label: '256K' },
  { value: 1000000, label: '1M' },
];

export function parseContextLimit(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1000 && value <= 2000000 ? value : null;
}
