import { validPlanPath } from './planContracts';

const SCAN_REASONS = new Set([
  '工作区文件检测已取消', '工作区文件检测达到时间上限', '无法完整遍历工作区',
  '工作区文件检测达到文件数上限', '文件不属于任务工作区', '文件名无法表示为 UTF-8',
  '无法读取工作区文件信息', '无法读取符号链接', '工作区文件检测达到读取量上限',
  '工作区文件在检测期间发生变化', '检测文件指向工作区外', '无法读取工作区文件',
  '无法完整读取工作区文件', '工作区包含无法检测的特殊文件',
]);

export interface CommandFileEvidence {
  paths: string[];
  total: number;
  complete: boolean;
  reason?: string;
  entries?: Array<{ path: string; kind: 'file' | 'removed' | 'other' | 'unknown' }>;
}

export function restoreCommandFileEvidence(value: unknown): CommandFileEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const validPath = (path: unknown): path is string => validPlanPath(path) && !/[\u007f\u202a-\u202e\u2066-\u2069]/.test(path);
  if (!Array.isArray(raw.paths) || raw.paths.length > 64 || !raw.paths.every(validPath)
    || new Set(raw.paths).size !== raw.paths.length || typeof raw.total !== 'number' || !Number.isSafeInteger(raw.total)
    || raw.total < raw.paths.length || raw.total > 40_000 || typeof raw.complete !== 'boolean'
    || raw.reason !== undefined && typeof raw.reason !== 'string'
    || raw.complete && typeof raw.reason === 'string' && Boolean(raw.reason.trim())) return undefined;
  const result: CommandFileEvidence = { paths: [...raw.paths], total: raw.total, complete: raw.complete };
  // 只传递平台枚举文案，防止第三方或旧回执把任意文本带回模型指令。
  if (typeof raw.reason === 'string' && SCAN_REASONS.has(raw.reason.replace(/^命令[前后]：/, ''))) result.reason = raw.reason;
  if (raw.entries === undefined || !raw.complete) return result;
  if (!Array.isArray(raw.entries) || raw.entries.length !== raw.paths.length) return undefined;
  const entries: NonNullable<CommandFileEvidence['entries']> = [];
  for (const [index, item] of raw.entries.entries()) {
    if (!item || typeof item !== 'object' || item.path !== raw.paths[index]
      || !['file', 'removed', 'other', 'unknown'].includes(item.kind)) return undefined;
    entries.push({ path: item.path, kind: item.kind });
  }
  return { ...result, entries };
}
