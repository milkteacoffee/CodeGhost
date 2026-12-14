import { validPlanPath } from './planContracts';

export interface BatchFileEvidence {
  status: 'committed' | 'rolled_back' | 'recovery_required';
  changed: string[];
  reverted: string[];
  conflicts: string[];
}

export const BATCH_FILE_TOOLS = new Set(['batch_replace', 'rename_symbol']);

/** 这两个工具只修改已有普通文件；通用批次和命令的路径可能表示删除，不能复用。 */
export function restoreBatchFileEvidence(value: unknown): BatchFileEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.status !== 'string' || !['committed', 'rolled_back', 'recovery_required'].includes(raw.status)) return undefined;
  const paths = (value: unknown): string[] | undefined => Array.isArray(value) && value.length <= 60
    && value.every(path => validPlanPath(path) && !/[\u007f\u202a-\u202e\u2066-\u2069]/.test(path))
    ? [...new Set(value as string[])] : undefined;
  const changed = paths(raw.changed), reverted = paths(raw.reverted), conflicts = paths(raw.conflicts);
  if (!changed || !reverted || !conflicts || (raw.status === 'committed' && (reverted.length || conflicts.length))) return undefined;
  return { status: raw.status as BatchFileEvidence['status'], changed, reverted, conflicts };
}
