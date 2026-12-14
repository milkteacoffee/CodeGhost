export const MIN_RECORD_CHARS = 80;
export const RECORD_PREFIX_CHARS = 10;

export function excerptRecord(text: string, limit: number): string {
  const maxChars = Math.max(0, Math.floor(limit));
  if (text.length <= maxChars) return text;
  const marker = '…[中间内容省略]…';
  if (maxChars <= marker.length) return text.slice(0, maxChars);
  const contentChars = maxChars - marker.length;
  const prefixChars = Math.ceil(contentChars / 2);
  const suffixChars = contentChars - prefixChars;
  return text.slice(0, prefixChars) + marker + (suffixChars > 0 ? text.slice(-suffixChars) : '');
}

export function sampleRecords(records: string[], budget: number, minChars = MIN_RECORD_CHARS): {
  sampled: string[];
  omitted: number;
} {
  if (records.length === 0) {
    return { sampled: [], omitted: 0 };
  }
  if (Math.floor(budget / records.length) >= minChars) {
    return { sampled: records, omitted: 0 };
  }
  const keep = Math.min(records.length, Math.max(1, Math.floor(budget / (minChars + RECORD_PREFIX_CHARS))));
  const step = (records.length - 1) / Math.max(1, keep - 1);
  return {
    sampled: Array.from({ length: keep }, (_, index) => records[Math.round(index * step)]),
    omitted: records.length - keep,
  };
}
