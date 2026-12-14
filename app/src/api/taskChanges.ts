import { invoke } from '@tauri-apps/api/core';
import type { CheckpointReviewTarget } from './checkpointReview';

export function formatCheckpointDate(value: string): string {
  const numeric = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false });
}

export type TaskChangeStatus = 'added' | 'modified' | 'deleted' | 'unavailable';

export interface TaskFileChange {
  path: string;
  status: TaskChangeStatus;
  /** null is an absent side, or unreadable contents when status is unavailable. */
  before: string | null;
  after: string | null;
  /** null means unknown, not zero. */
  additions: number | null;
  deletions: number | null;
  truncated: boolean;
  reason: string | null;
}

export interface TaskChangesReport {
  reviewTargets?: CheckpointReviewTarget[];
  runId: string | null;
  comparison: 'checkpoint-to-current';
  baselineStatus: 'available' | 'missing';
  /** Changed and unavailable paths only; unchanged paths are counted below. */
  files: TaskFileChange[];
  recordedFiles: number;
  comparedFiles: number;
  unchangedFiles: number;
  /** Partial totals unless countsExact is true. */
  additions: number;
  deletions: number;
  countsExact: boolean;
  truncated: boolean;
  coverage: 'recorded-paths-only';
  limitation: string;
  reason: string | null;
}

/**
 * Pass the current session/message's checkpoint runId. Missing IDs deliberately
 * return a missing baseline; they never select another task's newest checkpoint.
 * Existing listCheckpoints can populate an explicit workspace history selector.
 * The result compares saved preimages to current disk, not historical task output.
 */
export async function getTaskChanges(workspacePath: string, runId?: string): Promise<TaskChangesReport> {
  const workspace = workspacePath.trim();
  if (!workspace) throw new Error('缺少任务工作区，无法比较任务改动');
  if (runId !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(runId)) {
    throw new Error('检查点标识无效');
  }
  return invoke<TaskChangesReport>('get_task_changes', { workspacePath: workspace, runId: runId ?? null });
}

export interface TaskDiffRow {
  kind: 'add' | 'del' | 'context' | 'hunk';
  text: string;
  beforeLine?: number;
  afterLine?: number;
}

export interface TaskDiffRows {
  rows: TaskDiffRow[];
  truncated: boolean;
}

// Match the native per-file text/work limits; rendered rows have a further cap.
const MAX_BYTES = 256 * 1024;
const MAX_LINES = 2_000;
const MAX_WORK = 4_000_000;
const MAX_ROWS = 500;
const CONTEXT = 3;

function textLines(text: string): string[] {
  // Keep newline bytes for equality, including final-newline and CRLF changes.
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Bounded exact line LCS, with the same insert/delete semantics as native counts.
 * Empty/absent sides produce additions/deletions. Call only for available files;
 * unavailable contents must be rendered with their reason, never as an empty diff.
 */
export function buildTaskDiffRows(before: string | null, after: string | null): TaskDiffRows {
  const oldText = before ?? '';
  const newText = after ?? '';
  const encoder = new TextEncoder();
  if (oldText.length > MAX_BYTES || newText.length > MAX_BYTES
    || encoder.encode(oldText).length > MAX_BYTES || encoder.encode(newText).length > MAX_BYTES) {
    return { rows: [], truncated: true };
  }
  const oldLines = textLines(oldText);
  const newLines = textLines(newText);
  let start = 0;
  while (start < Math.min(oldLines.length, newLines.length) && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (start === oldLines.length && start === newLines.length) return { rows: [], truncated: false };
  const oldSize = oldEnd - start;
  const newSize = newEnd - start;
  if (oldSize > MAX_LINES || newSize > MAX_LINES) return { rows: [], truncated: true };
  if (oldSize * newSize > MAX_WORK) return { rows: [], truncated: true };
  const width = newSize + 1;
  const table = new Uint16Array((oldSize + 1) * width);
  for (let i = oldSize - 1; i >= 0; i--) {
    for (let j = newSize - 1; j >= 0; j--) {
      table[i * width + j] = oldLines[start + i] === newLines[start + j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const all: TaskDiffRow[] = [];
  const display = (text: string) => text.replace(/\r?\n$/, '');
  let oldIndex = 0;
  let newIndex = 0;
  const context = () => {
    all.push({ kind: 'context', text: display(oldLines[oldIndex]), beforeLine: oldIndex + 1, afterLine: newIndex + 1 });
    oldIndex++;
    newIndex++;
  };
  while (oldIndex < start) context();
  while (oldIndex < oldEnd || newIndex < newEnd) {
    if (oldIndex < oldEnd && newIndex < newEnd && oldLines[oldIndex] === newLines[newIndex]) {
      context();
    } else if (oldIndex < oldEnd && (newIndex === newEnd
      || table[(oldIndex - start + 1) * width + newIndex - start]
        >= table[(oldIndex - start) * width + newIndex - start + 1])) {
      all.push({ kind: 'del', text: display(oldLines[oldIndex]), beforeLine: ++oldIndex });
    } else {
      all.push({ kind: 'add', text: display(newLines[newIndex]), afterLine: ++newIndex });
    }
  }
  while (oldIndex < oldLines.length) context();

  // Keep real line numbers through omitted context and group nearby changes.
  const intervals: Array<[number, number]> = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].kind === 'context') continue;
    const begin = Math.max(0, i - CONTEXT);
    const end = Math.min(all.length, i + CONTEXT + 1);
    const last = intervals[intervals.length - 1];
    if (last && begin <= last[1]) last[1] = end;
    else intervals.push([begin, end]);
  }
  const rows: TaskDiffRow[] = [];
  for (const [begin, end] of intervals) {
    const segment = all.slice(begin, end);
    const oldRows = segment.filter(row => row.beforeLine !== undefined);
    const newRows = segment.filter(row => row.afterLine !== undefined);
    const oldStart = oldRows[0]?.beforeLine ?? Math.max(0, (newRows[0]?.afterLine ?? 1) - 1);
    const newStart = newRows[0]?.afterLine ?? Math.max(0, (oldRows[0]?.beforeLine ?? 1) - 1);
    if (rows.length >= MAX_ROWS) return { rows, truncated: true };
    rows.push({ kind: 'hunk', text: `@@ -${oldStart},${oldRows.length} +${newStart},${newRows.length} @@` });
    for (const row of segment) {
      if (rows.length >= MAX_ROWS) return { rows, truncated: true };
      rows.push(row);
    }
  }
  return { rows, truncated: false };
}
