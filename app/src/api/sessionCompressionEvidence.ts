import { excerptRecord, MIN_RECORD_CHARS } from './compactionSampling';

const PRIORITY_SHARE = 0.6;
const RECORD_SEPARATOR = '\n';
const EVIDENCE_CATEGORIES = ['request', 'execution', 'plan', 'decision'] as const;
type EvidenceCategory = typeof EVIDENCE_CATEGORIES[number];

export interface CompressionEvidence {
  text: string;
  indices: number[];
  omitted: number;
  excerpted: number;
}

function category(record: string): EvidenceCategory | undefined {
  if (/^用户[：:]/.test(record)) return 'request';
  if (/^(验证 |成果\[)/.test(record) || /^步骤 .*；失败[：:]/.test(record)) return 'execution';
  if (/^(计划 |步骤 )/.test(record)) return 'plan';
  if (/^Agent[：:]\s*(决策|约束|未解决|错误|失败|验证结果|decision|constraint|unresolved|error|failure)/i.test(record)) {
    return 'decision';
  }
  return undefined;
}

function evenly(indices: number[], count: number): number[] {
  if (count >= indices.length) return indices;
  if (count <= 0) return [];
  if (count === 1) return [indices[indices.length - 1]];
  const step = (indices.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, position) => indices[Math.round(position * step)]);
}

function selectIndices(records: string[], capacity: number): number[] {
  const all = records.map((_, index) => index);
  if (capacity >= records.length) return all;
  if (capacity < 2) return evenly(all, capacity);
  const selected = new Set([0, records.length - 1]);
  const categories = new Map<EvidenceCategory, number[]>(EVIDENCE_CATEGORIES.map(kind => [kind, []]));
  for (const index of all) {
    const group = category(records[index]);
    if (group && !selected.has(index)) categories.get(group)!.push(index);
  }
  const groups = [...categories.values()];
  const quotas = groups.map(() => 0);
  const priorityCount = groups.reduce((sum, group) => sum + group.length, 0);
  const prioritySlots = Math.min(priorityCount, Math.ceil((capacity - selected.size) * PRIORITY_SHARE));
  let remaining = prioritySlots;
  while (remaining > 0) {
    for (const [groupIndex, group] of groups.entries()) {
      if (remaining > 0 && quotas[groupIndex] < group.length) {
        quotas[groupIndex]++;
        remaining--;
      }
    }
  }
  for (const [groupIndex, group] of groups.entries()) {
    for (const index of evenly(group, quotas[groupIndex])) selected.add(index);
  }
  const candidates = all.filter(index => !selected.has(index));
  for (const index of evenly(candidates, capacity - selected.size)) selected.add(index);
  return [...selected].sort((left, right) => left - right);
}

function report(total: number, retained: number, excerpted: number): string {
  return `（压缩取样v2：原始 ${total} 条，保留 ${retained} 条，整项省略 ${total - retained} 条，`
    + `保留项中首尾摘录 ${excerpted} 条；按关键类别优先、时间均匀补位，依原序号排列。`
    + '类型不代表可信或已完成；被省略的记录或中间内容不能视为不存在或已处理。）';
}

function allocateLengths(records: string[], indices: number[], budget: number): number[] {
  const overhead = indices.reduce((sum, index) => sum + `[${index}] `.length + RECORD_SEPARATOR.length, 0);
  const lengths = indices.map(index => Math.min(records[index].length, MIN_RECORD_CHARS));
  let remaining = budget - overhead - lengths.reduce((sum, length) => sum + length, 0);
  let pending = indices.map((_, position) => position)
    .filter(position => lengths[position] < records[indices[position]].length);
  while (remaining > 0 && pending.length > 0) {
    const share = Math.max(1, Math.floor(remaining / pending.length));
    for (const position of pending) {
      const added = Math.min(share, remaining, records[indices[position]].length - lengths[position]);
      lengths[position] += added;
      remaining -= added;
    }
    pending = pending.filter(position => lengths[position] < records[indices[position]].length);
  }
  return lengths;
}

export function buildCompressionEvidence(records: string[], budget: number): CompressionEvidence {
  const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0;
  const noteReserve = report(records.length, records.length, records.length).length
    + String(records.length).length * 3 + RECORD_SEPARATOR.length;
  const available = Math.max(0, limit - noteReserve);
  const fullLength = records.reduce((sum, record, index) => sum + `[${index}] `.length
    + record.length + RECORD_SEPARATOR.length, 0);
  const prefixLength = `[${Math.max(0, records.length - 1)}] `.length + RECORD_SEPARATOR.length;
  const capacity = fullLength <= available ? records.length : Math.floor(available / (MIN_RECORD_CHARS + prefixLength));
  const indices = selectIndices(records, capacity);
  const lengths = allocateLengths(records, indices, available);
  const excerpted = indices.filter((index, position) => lengths[position] < records[index].length).length;
  const note = report(records.length, indices.length, excerpted);
  const body = indices.map((index, position) => `[${index}] ${excerptRecord(records[index], lengths[position])}`);
  const text = indices.length > 0 ? [note, ...body].join(RECORD_SEPARATOR) : excerptRecord(note, limit);
  return { text, indices, omitted: records.length - indices.length, excerpted };
}

export function excerptPreviousMemory(previousText: string | undefined, limit: number): string {
  const previous = previousText?.trim() ?? '';
  const excerpt = excerptRecord(previous, limit);
  return excerpt.length < previous.length
    ? `已有记忆原 ${previous.length} 字符，首尾摘录 ${excerpt.length} 字符；中间被省略的内容不能视为不存在或已处理。\n${excerpt}`
    : excerpt;
}
