import assert from 'node:assert/strict';
import { buildTaskDiffRows, formatCheckpointDate, getTaskChanges, type TaskChangesReport } from '../api/taskChanges';

const calls: Array<{ command: string; args: unknown }> = [];
const fixture: TaskChangesReport = {
  runId: 'selected-run', comparison: 'checkpoint-to-current', baselineStatus: 'available',
  files: [], recordedFiles: 1, comparedFiles: 1, unchangedFiles: 1,
  additions: 0, deletions: 0, countsExact: true, truncated: false,
  coverage: 'recorded-paths-only', limitation: 'fixture coverage limitation', reason: null,
};
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: {
  invoke: async (command: string, args: unknown) => {
    calls.push({ command, args });
    return fixture;
  },
} } });
assert.equal(await getTaskChanges(' fixture-workspace ', 'selected-run'), fixture);
assert.deepEqual(calls[0], { command: 'get_task_changes', args: { workspacePath: 'fixture-workspace', runId: 'selected-run' } });
await getTaskChanges('fixture-workspace');
assert.deepEqual(calls[1].args, { workspacePath: 'fixture-workspace', runId: null });
await assert.rejects(getTaskChanges(' '), /工作区/);
await assert.rejects(getTaskChanges('fixture-workspace', '../escape'), /标识/);
assert.equal(calls.length, 2);

const result = buildTaskDiffRows('a\nb\nc\nd\n', 'a\nx\nc\ny\nd\n');
assert.equal(result.truncated, false);
assert.equal(result.rows.filter(row => row.kind === 'add').length, 2);
assert.equal(result.rows.filter(row => row.kind === 'del').length, 1);
assert.deepEqual(result.rows.find(row => row.kind === 'context' && row.text === 'c'), {
  kind: 'context', text: 'c', beforeLine: 3, afterLine: 3,
});
assert.deepEqual(result.rows.find(row => row.kind === 'add' && row.text === 'y'), {
  kind: 'add', text: 'y', afterLine: 4,
});
assert.equal(result.rows[0].text, '@@ -1,4 +1,5 @@');
assert.deepEqual(buildTaskDiffRows('same\n', 'same\n'), { rows: [], truncated: false });
assert.equal(buildTaskDiffRows(null, 'one\ntwo').rows.filter(row => row.kind === 'add').length, 2);
assert.equal(buildTaskDiffRows('one\ntwo', null).rows.filter(row => row.kind === 'del').length, 2);
assert.equal(buildTaskDiffRows('line', 'line\n').rows.filter(row => row.kind === 'add').length, 1);
assert.equal(buildTaskDiffRows('line\r\n', 'line\n').rows.filter(row => row.kind === 'del').length, 1);
assert.deepEqual(buildTaskDiffRows(null, ''), { rows: [], truncated: false });

const oldLines = Array.from({ length: 40 }, (_, index) => `line${index + 1}\n`);
const newLines = [...oldLines];
newLines[2] = 'first edit\n';
newLines[34] = 'second edit\n';
const hunks = buildTaskDiffRows(oldLines.join(''), newLines.join(''));
assert.equal(hunks.rows.filter(row => row.kind === 'hunk').length, 2);
assert.equal(hunks.rows.find(row => row.text === 'second edit')?.afterLine, 35);
assert(!hunks.rows.some(row => row.text === 'line20'));

const capped = buildTaskDiffRows(null, 'new\n'.repeat(600));
assert(capped.truncated && capped.rows.length <= 500);
assert(buildTaskDiffRows(null, 'x'.repeat(256 * 1024 + 1)).truncated);
assert(buildTaskDiffRows(null, 'x\n'.repeat(2001)).truncated);
assert(buildTaskDiffRows(null, '字'.repeat(100_000)).truncated);
const largeFile = Array.from({ length: 5000 }, (_, index) => `line${index}\n`).join('');
const smallChange = buildTaskDiffRows(largeFile, largeFile.replace('line2500\n', 'changed2500\n'));
assert.equal(smallChange.truncated, false, '大文件局部修改自动比较，不要求用户学习行数限制');
assert.equal(smallChange.rows.find(row => row.kind === 'add')?.afterLine, 2501);
assert.equal(smallChange.rows.filter(row => row.kind === 'del').length, 1);
assert(smallChange.rows.length < 12, '只显示改动及附近上下文');

// Compare many repeated-line cases to a small independent edit-distance oracle.
function counts(before: string[], after: string[]): [number, number] {
  const table = Array.from({ length: before.length + 1 }, () => Array<number>(after.length + 1).fill(0));
  for (let i = 1; i <= before.length; i++) {
    for (let j = 1; j <= after.length; j++) {
      table[i][j] = before[i - 1] === after[j - 1]
        ? table[i - 1][j - 1] + 1 : Math.max(table[i - 1][j], table[i][j - 1]);
    }
  }
  const common = table[before.length][after.length];
  return [after.length - common, before.length - common];
}
for (let seed = 0; seed < 100; seed++) {
  const before = Array.from({ length: seed % 9 }, (_, i) => `${(seed * 7 + i * 3) % 4}\n`);
  const after = Array.from({ length: (seed * 3) % 11 }, (_, i) => `${(seed + i * 5) % 4}\n`);
  const rows = buildTaskDiffRows(before.join(''), after.join(''));
  assert(!rows.truncated);
  assert.deepEqual([rows.rows.filter(row => row.kind === 'add').length,
    rows.rows.filter(row => row.kind === 'del').length], counts(before, after), `seed ${seed}`);
}
assert.notEqual(formatCheckpointDate('1793100000000'), '', 'native millisecond timestamps render as dates');
assert.notEqual(formatCheckpointDate('2026-10-22T15:00:00Z'), '', 'ISO history timestamps remain supported');
assert.equal(formatCheckpointDate('invalid'), '', 'invalid timestamps do not expose Invalid Date');

console.log('task changes: scoped IPC, exact diff rows, line numbers, dates, hunks, and limits passed');
