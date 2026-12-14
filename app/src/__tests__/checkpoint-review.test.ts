import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { backgroundWork } from '../api/backgroundWork';
import { workspaceAdmission } from '../api/workspaceAdmission';
import { CHECKPOINT_REVIEWED, canReviewEntireCheckpoint, checkpointReviewWork, reviewCheckpoint, stopCheckpointReviewWork, type CheckpointReviewReport, type CheckpointReviewTarget } from '../api/checkpointReview';
import type { TaskChangesReport } from '../api/taskChanges';

const workspace = 'D:/checkpoint-review-fixture';
const target: CheckpointReviewTarget = { path: 'src/main.ts', beforeFingerprint: 'sha256:' + 'a'.repeat(64), currentFingerprint: 'sha256:' + 'b'.repeat(64) };
const calls: Array<{ command: string; args: unknown }> = [];
let nativeFailure: string | undefined;
const response: CheckpointReviewReport = { runId: 'selected-run', action: 'keep', paths: [target.path], remaining: null, cleanupWarnings: [] };
const fixtureWindow = Object.assign(new EventTarget(), { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => {
  calls.push({ command, args }); if (nativeFailure) throw new Error(nativeFailure); return response;
} } });
Object.assign(globalThis, { window: fixtureWindow });
const finishes: Array<() => void> = [];
afterEach(() => { finishes.splice(0).forEach(finish => finish()); calls.length = 0; nativeFailure = undefined; assert.equal(workspaceAdmission.activeCount(), 0); });

test('review invokes only the selected task and publishes persistent remaining state', async () => {
  let detail: unknown;
  const listener = (event: Event) => { detail = (event as CustomEvent).detail; };
  fixtureWindow.addEventListener(CHECKPOINT_REVIEWED, listener);
  try {
    assert.equal(await reviewCheckpoint(` ${workspace} `, 'selected-run', 'keep', [target]), response);
    assert.deepEqual(calls, [{ command: 'review_checkpoint', args: { workspacePath: workspace, runId: 'selected-run', action: 'keep', targets: [target], all: false } }]);
    assert.deepEqual(detail, { workspacePath: workspace, report: response });
  } finally { fixtureWindow.removeEventListener(CHECKPOINT_REVIEWED, listener); }
});

test('bad scopes and fingerprints fail before native writes', async () => {
  for (const [scope, run, selection] of [['', 'selected-run', [target]], [workspace, '../escape', [target]], [workspace, 'selected-run', []], [workspace, 'selected-run', [target, target]], [workspace, 'selected-run', [{ ...target, currentFingerprint: 'unknown' }]], [workspace, 'selected-run', Array.from({ length: 201 }, (_, index) => ({ ...target, path: `file-${index}` }))]] as const) {
    await assert.rejects(reviewCheckpoint(scope, run, 'keep', selection));
  }
  assert.equal(calls.length, 0);
});

test('running and stopping tasks cannot be confirmed and stop targets only overlapping workspaces', async () => {
  let stopped = 0; let unrelated = 0;
  finishes.push(backgroundWork.begin({ kind: 'conversation', title: 'same project', workspacePath: workspace }, () => { stopped++; }));
  finishes.push(backgroundWork.begin({ kind: 'conversation', title: 'other project', workspacePath: 'D:/other-project' }, () => { unrelated++; }));
  await assert.rejects(reviewCheckpoint(workspace, 'selected-run', 'restore', [target]), /仍在执行/);
  stopCheckpointReviewWork(workspace + '/src');
  stopCheckpointReviewWork(workspace);
  assert.equal(stopped, 1); assert.equal(unrelated, 0);
  assert.equal(checkpointReviewWork(workspace)[0].stopping, true);
  await assert.rejects(reviewCheckpoint(workspace, 'selected-run', 'keep', [target]), /停止收尾/);
  assert.equal(calls.length, 0);
});

test('unregistered workspace writer still blocks through shared admission', async () => {
  const lease = workspaceAdmission.acquire(workspace + '/src', false);
  try { await assert.rejects(reviewCheckpoint(workspace, 'selected-run', 'restore', [target]), /冲突任务/); }
  finally { lease.release(); }
  assert.equal(calls.length, 0);
});

test('native failure releases the workspace and permits an explicit retry', async () => {
  nativeFailure = '文件在查看差异后已变化';
  await assert.rejects(reviewCheckpoint(workspace, 'selected-run', 'restore', [target]), /查看差异后已变化/);
  assert.equal(workspaceAdmission.activeCount(), 0);
  nativeFailure = undefined;
  await reviewCheckpoint(workspace, 'selected-run', 'keep', [target], true);
  assert.equal(calls.length, 2);
});

test('updating prevents review work from starting', async () => {
  const release = backgroundWork.acquireUpdate();
  try { await assert.rejects(reviewCheckpoint(workspace, 'selected-run', 'keep', [target]), /准备更新/); }
  finally { release(); }
});

test('bulk requires a complete fresh comparison including unchanged files', () => {
  const report: TaskChangesReport = { runId: 'selected-run', baselineStatus: 'available', comparison: 'checkpoint-to-current', files: [], recordedFiles: 1, comparedFiles: 1, unchangedFiles: 1, additions: 0, deletions: 0, countsExact: true, truncated: false, coverage: 'recorded-paths-only', limitation: 'fixture', reason: null, reviewTargets: [target] };
  assert.equal(canReviewEntireCheckpoint(report), true);
  for (const partial of [{ truncated: true }, { comparedFiles: 0 }, { recordedFiles: 0 }, { reviewTargets: [] }, { reviewTargets: undefined }, { baselineStatus: 'missing' as const }]) {
    assert.equal(canReviewEntireCheckpoint({ ...report, ...partial }), false);
  }
});
