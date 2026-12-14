import { invoke } from '@tauri-apps/api/core';
import type { CheckpointSummary } from './checkpoint';
import { workspaceAdmission } from './workspaceAdmission';
import { backgroundWork } from './backgroundWork';
import { workspacesOverlap } from './runScheduler';
import type { TaskChangesReport } from './taskChanges';

export const CHECKPOINT_REVIEWED = 'codeghost:checkpoint-reviewed';
export type CheckpointReviewAction = 'keep' | 'restore';
export interface CheckpointReviewTarget {
  path: string;
  beforeFingerprint: string;
  currentFingerprint: string;
}
export interface CheckpointReviewReport {
  runId: string;
  action: CheckpointReviewAction;
  paths: string[];
  remaining: CheckpointSummary | null;
  cleanupWarnings: string[];
}
export interface CheckpointReviewEvent { workspacePath: string; report: CheckpointReviewReport }

export function canReviewEntireCheckpoint(report: TaskChangesReport): boolean {
  return report.baselineStatus === 'available' && report.recordedFiles > 0 && !report.truncated
    && report.comparedFiles === report.recordedFiles && report.reviewTargets?.length === report.recordedFiles;
}

export function checkpointReviewWork(workspacePath: string) {
  return backgroundWork.getSnapshot().work.filter(work => workspacesOverlap(work.workspacePath, workspacePath));
}

export function stopCheckpointReviewWork(workspacePath: string): void {
  for (const work of checkpointReviewWork(workspacePath)) { backgroundWork.stop(work.id); }
}

export async function reviewCheckpoint(
  workspacePath: string, runId: string, action: CheckpointReviewAction,
  targets: readonly CheckpointReviewTarget[], all = false,
): Promise<CheckpointReviewReport> {
  const workspace = workspacePath.trim();
  if (!workspace || !/^[a-zA-Z0-9_-]{1,64}$/.test(runId)) { throw new Error('缺少有效的任务工作区或修改前快照'); }
  if (!['keep', 'restore'].includes(action) || !targets.length || targets.length > 200
    || new Set(targets.map(target => target.path)).size !== targets.length
    || targets.some(target => !target.path || [target.beforeFingerprint, target.currentFingerprint].some(value => !/^(?:missing|sha256:[a-f0-9]{64})$/.test(value)))) {
    throw new Error('缺少有效的文件审查凭据，请刷新差异后重试');
  }
  backgroundWork.assertCanStart();
  if (checkpointReviewWork(workspace).length) { throw new Error('任务仍在执行或停止收尾中，请等待结束后再确认改动'); }
  const lease = workspaceAdmission.acquire(workspace, false);
  try {
    await lease.bindNative();
    const report = await invoke<CheckpointReviewReport>('review_checkpoint', { workspacePath: workspace, runId, action, targets, all });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent<CheckpointReviewEvent>(CHECKPOINT_REVIEWED, { detail: { workspacePath: workspace, report } }));
    }
    return report;
  } finally { lease.release(); }
}
