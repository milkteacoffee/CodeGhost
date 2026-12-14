export function codePrecisionSummary(tool: string, result: unknown): string | undefined {
  if (tool !== 'search_symbols' && tool !== 'find_references') return;
  const raw = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const items = Array.isArray(result) ? result : Array.isArray(raw.items) ? raw.items : null;
  if (!items) return '检索精度未知，请核对原始结果';
  const counts = { exact: 0, heuristic: 0, semantic: 0, syntactic: 0, textual: 0, unknown: 0 };
  for (const item of items) {
    const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const precision = tool === 'search_symbols' ? entry.precision : entry.confidence;
    if (tool === 'search_symbols' && (precision === 'exact' || precision === 'heuristic')) counts[precision]++;
    else if (tool === 'find_references' && (precision === 'semantic' || precision === 'syntactic' || precision === 'textual')) counts[precision]++;
    else counts.unknown++;
  }
  const labels = { exact: '精确语法', heuristic: '启发式（需核对）', semantic: '语义', syntactic: '语法', textual: '文本匹配（需核对）', unknown: '精度未知' };
  const summary = (Object.keys(counts) as Array<keyof typeof counts>).filter(key => counts[key]).map(key => `${labels[key]} ${counts[key]} 项`).join(' · ');
  const omitted = typeof raw.omitted === 'number' && Number.isSafeInteger(raw.omitted) && raw.omitted > 0 ? `；另省略 ${raw.omitted} 项` : '';
  return `${summary || '本次没有检索命中；不代表项目中不存在'}${omitted}`;
}
