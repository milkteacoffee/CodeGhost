import { invoke } from '@tauri-apps/api/core';
import { workspaceAdmission } from './workspaceAdmission';

/**
 * 任务级检查点（Checkpoint / Rewind）前端封装。
 *
 * 设计原则：**静默记录、显式回滚**。
 * - 记录是自动的，不打扰用户，也不在审查区堆砌内部状态；
 * - 回滚必须由用户在明确入口触发，且回滚前会展示将被改动的文件。
 *
 * 与 `taskSafety` 的分工：那边只做指纹校验（证明没被偷改），
 * 这边存原始内容（真正能还原）。
 */

export interface CheckpointSummary {
  runId: string;
  createdAt: string;
  label: string;
  fileCount: number;
  paths?: string[];
  partial?: boolean;
  totalBytes: number;
}

export interface RestoreReport {
  runId: string;
  /** 被还原为原内容的文件。 */
  restored: string[];
  /** 原不存在、回滚时被删除的文件。 */
  removed: string[];
  /** 内容已一致、无需改动的文件。 */
  unchanged: string[];
}

/** 检查点数量超出上限时，最旧的会被自动清理。 */
export const MAX_CHECKPOINTS = 30;
/** 单次检查点最多记录的文件数，与 Rust 侧保持一致。 */
export const MAX_CHECKPOINT_FILES = 200;

function requireWorkspace(workspacePath: string | undefined): string {
  const trimmed = (workspacePath || '').trim();
  if (!trimmed) throw new Error('缺少工作区，无法使用检查点功能');
  return trimmed;
}

/** 生成符合 Rust 侧校验规则的 runId（仅字母数字、-、_）。 */
export function newCheckpointId(): string {
  const uuid = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `ck-${uuid.replace(/[^a-zA-Z0-9-]/g, '')}`;
}

export async function createCheckpoint(
  workspacePath: string,
  paths: string[],
  label = '',
  runId = newCheckpointId(),
): Promise<CheckpointSummary> {
  // 文件名中的空白与 BOM 是路径的一部分，不能归一化成另一个文件。
  const root = requireWorkspace(workspacePath);
  const unique = [...new Set(paths.filter(path => path.length > 0).map(path => checkpointRelativePath(root, path)))];
  if (!unique.length) throw new Error('没有需要记录的文件');
  if (unique.length > MAX_CHECKPOINT_FILES) throw new Error(`单次最多记录 ${MAX_CHECKPOINT_FILES} 个文件`);
  return invoke('create_checkpoint', {
    workspacePath: root,
    runId,
    label,
    paths: unique,
  });
}

/** 原生检查点只接受项目相对路径；子目录任务传入绝对目标时统一在IPC边界转换。 */
export function checkpointRelativePath(root: string, path: string): string {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  const base = normalize(root).replace(/\/+$/, ''), target = normalize(path);
  const windows = /^[a-z]:|^\/\//i.test(base);
  const compare = (value: string) => windows ? value.toLowerCase() : value;
  const absolute = /^(?:[a-z]:|\/)/i.test(target);
  if (absolute && !compare(target).startsWith(compare(base + '/'))) throw new Error('检查点目标不属于当前项目');
  const relative = absolute ? target.slice(base.length + 1) : target;
  if (relative.split('/').some(part => part === '..') || /[:\u0000]/.test(relative)) throw new Error('检查点路径不能包含上级目录或非法字符');
  const parts = relative.split('/').filter(part => part && part !== '.');
  if (!parts.length) throw new Error('检查点必须指向项目内文件');
  return parts.join('/');
}

export async function listCheckpoints(workspacePath: string): Promise<CheckpointSummary[]> {
  return invoke('list_checkpoints', { workspacePath: requireWorkspace(workspacePath) });
}

/**
 * 回滚到某个检查点。
 * `only` 非空时只回滚所列文件；省略表示回滚该检查点记录的全部文件。
 */
export async function restoreCheckpoint(
  workspacePath: string,
  runId: string,
  only?: string[],
): Promise<RestoreReport> {
  const scoped = only === undefined ? undefined : [...new Set(only.filter(path => path.length > 0))];
  const lease = workspaceAdmission.acquire(requireWorkspace(workspacePath), false);
  try {
    await lease.bindNative();
    return await invoke('restore_checkpoint', { workspacePath, runId, only: scoped });
  } finally { lease.release(); }
}

export async function dropCheckpoint(workspacePath: string, runId: string): Promise<boolean> {
  return invoke('drop_checkpoint', { workspacePath: requireWorkspace(workspacePath), runId });
}

/** 供 UI 展示：把回滚结果压缩成一句人话。 */
export function describeRestore(report: RestoreReport): string {
  const parts: string[] = [];
  if (report.restored.length) parts.push(`还原 ${report.restored.length} 个文件`);
  if (report.removed.length) parts.push(`删除 ${report.removed.length} 个新增文件`);
  if (!parts.length) return '工作区已与检查点一致，无需改动';
  if (report.unchanged.length) parts.push(`${report.unchanged.length} 个文件未变`);
  return parts.join('，');
}

/** 供 UI 展示：检查点的时间与规模摘要。 */
export function describeCheckpoint(summary: CheckpointSummary): string {
  const size = summary.totalBytes < 1024
    ? `${summary.totalBytes} B`
    : summary.totalBytes < 1024 * 1024
      ? `${(summary.totalBytes / 1024).toFixed(1)} KB`
      : `${(summary.totalBytes / 1024 / 1024).toFixed(1)} MB`;
  return `${summary.fileCount} 个可恢复目标 · 修改前备份 ${size}${summary.partial ? ' · 部分目标未记录' : ''}`;
}
