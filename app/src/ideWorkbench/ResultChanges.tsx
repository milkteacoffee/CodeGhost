import { ResultTaskChanges } from '../components/ResultTaskChanges';
import type { getTaskChanges, TaskChangesReport, TaskFileChange } from '../api/taskChanges';
import type { TextFilePage } from '../api/textFilePage';
import { useCallback } from 'react';
import type { reviewCheckpoint, CheckpointReviewReport } from '../api/checkpointReview';
import { workspaceRequest } from './Management';
import { request } from './protocol';

/** 与PC复用真实快照、确认和差异展示，宿主只替换传输适配。 */
export function ResultChanges({ workspacePath, sessionId, runId, running }: { workspacePath: string; sessionId?: string; runId: string; running: boolean }) {
  const binding = { checkpointWorkspacePath: workspacePath, sessionId };
  const loadReport: typeof getTaskChanges = useCallback(async (_workspace, id) =>
    (await workspaceRequest<{ report: TaskChangesReport }>({ action: 'changes', runId: id, checkpointWorkspacePath: workspacePath, sessionId })).report,
    [workspacePath, sessionId]);
  const reviewChanges: typeof reviewCheckpoint = useCallback(async (_workspace, id, decision, targets, all) =>
    (await workspaceRequest<{ report: CheckpointReviewReport }>({ action: 'review', runId: id, decision, targets, all, checkpointWorkspacePath: workspacePath, sessionId })).report,
    [workspacePath, sessionId]);
  const loadDifference = useCallback(async (path: string) =>
    (await workspaceRequest<{ file: TaskFileChange }>({ action: 'diff', runId, path, checkpointWorkspacePath: workspacePath, sessionId })).file, [runId, workspacePath, sessionId]);
  return <ResultTaskChanges workspacePath={workspacePath} checkpointRunId={runId} revision={0} running={running}
    inline docked loadReport={loadReport} reviewChanges={reviewChanges} loadDifference={loadDifference}
    onOpenFile={path => request('openFile', { path })}
    loadPage={async (_workspace, request) => (await workspaceRequest<{ page: TextFilePage }>({ action: 'filePage', ...request, ...binding })).page} />;
}
