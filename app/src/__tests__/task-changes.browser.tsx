import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TaskChanges } from '../components/TaskChanges';
import { IconSprite } from '../components/Icons';
import type { TaskChangesReport, TaskFileChange } from '../api/taskChanges';
import type { CheckpointSummary } from '../api/checkpoint';
import '../design.css';

// Run only through the isolated fixture server: every native call is synthetic.
type Scenario = 'ordinary' | 'missing' | 'partial' | 'history' | 'delayed' | 'global-cap-empty';
const WORKSPACE_A = 'D:/synthetic-non-git-workspace-a';
const WORKSPACE_B = 'D:/synthetic-non-git-workspace-b';
const calls: Array<{ command: string; workspacePath?: string; runId?: string | null }> = [];
let updateCalls: (() => void) | undefined;
let resolveOld: (() => void) | undefined;
let scenario: Scenario = 'ordinary';
let phase = 'workspace A';

const limitation = '仅比较已记录路径与当前磁盘内容；命令执行等未捕获改动可能缺失。当前内容可能包含后续编辑，并非任务结束时的历史快照。';
const file = (path: string, status: TaskFileChange['status'], before: string | null, after: string | null, additions: number | null, deletions: number | null): TaskFileChange => ({ path, status, before, after, additions, deletions, truncated: false, reason: null });
const makeReport = (runId: string, files: TaskFileChange[], extra: Partial<TaskChangesReport> = {}): TaskChangesReport => ({
  runId, comparison: 'checkpoint-to-current', baselineStatus: 'available', files,
  recordedFiles: files.length, comparedFiles: files.filter(item => item.status !== 'unavailable').length,
  unchangedFiles: 0, additions: files.reduce((sum, item) => sum + (item.additions ?? 0), 0),
  deletions: files.reduce((sum, item) => sum + (item.deletions ?? 0), 0),
  countsExact: true, truncated: false, coverage: 'recorded-paths-only', limitation, reason: null, ...extra,
});
const ordinaryFiles: TaskFileChange[] = [
  file('src/added.ts', 'added', null, 'export const added = 1;\nexport const second = 2;\n', 2, 0),
  file('src/modified.ts', 'modified', 'const header = 0;\nconst old = 1;\nconst keep = 2;\nconst tail = 3;\n', 'const header = 0;\nconst next = 1;\nconst keep = 2;\nconst extra = 4;\nconst tail = 3;\n', 2, 1),
  file('src/deleted.ts', 'deleted', 'export const removed = true;\n', null, 0, 1),
];
const newest: CheckpointSummary = { runId: 'newest-run', createdAt: '2026-10-22T15:00:00Z', label: 'Newest unrelated project task', fileCount: 1, totalBytes: 12 };
const older: CheckpointSummary = { runId: 'older-run', createdAt: '2026-10-21T12:00:00Z', label: 'Explicit older project task', fileCount: 1, totalBytes: 10 };
const current: CheckpointSummary = { runId: 'ordinary-run', createdAt: '2026-10-22T14:00:00Z', label: 'Ordinary non-Git changes', fileCount: 3, totalBytes: 100 };

Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: {
  invoke(command: string, args: { workspacePath?: string; runId?: string | null } = {}) {
    calls.push({ command, workspacePath: args.workspacePath, runId: args.runId });
    updateCalls?.();
    if (command === 'list_checkpoints') {
      if (scenario === 'history') return Promise.resolve([newest, older]);
      if (scenario === 'delayed') {
        if (args.workspacePath === WORKSPACE_A) return new Promise<CheckpointSummary[]>(resolve => {
          const previous = resolveOld;
          resolveOld = () => { previous?.(); resolve([{ ...current, runId: 'shared-run', label: 'STALE A HISTORY' }]); };
        });
        return Promise.resolve([{ ...current, runId: 'shared-run', label: 'Fresh B history' }]);
      }
      return Promise.resolve([newest, current]);
    }
    if (command !== 'get_task_changes') return Promise.reject(new Error(`Forbidden fixture IPC: ${command}`));
    const id = args.runId || 'none';
    if (scenario === 'missing') return Promise.resolve(makeReport(id, [], {
      baselineStatus: 'missing', countsExact: false, reason: '所选检查点不存在或已被清理，无法确定任务改动',
    }));
    if (scenario === 'global-cap-empty') return Promise.resolve(makeReport(id, [], {
      recordedFiles: 101, comparedFiles: 100, unchangedFiles: 100, countsExact: false,
      truncated: true, reason: '已达到比较文件数上限，部分记录未读取',
    }));
    if (scenario === 'partial') return Promise.resolve(makeReport(id, [
      { ...file('assets/unavailable.bin', 'unavailable', null, null, null, null), reason: '二进制内容无法进行文本比较' },
      { ...file('src/a-very-long-path-to-confirm-the-narrow-review-pane-wraps-cleanly/large.ts', 'modified', 'before\n', 'after\n', null, null), truncated: true, reason: '行比较超过计算量上限，增删行数未知' },
    ], { recordedFiles: 101, countsExact: false, truncated: true, reason: '已达到比较文件数上限，部分记录未读取' }));
    if (scenario === 'history') return Promise.resolve(makeReport(id, [file(
      id === 'older-run' ? 'explicit-older-selection.ts' : 'unrelated-newest.ts', 'added', null, `${id}\n`, 1, 0,
    )]));
    if (scenario === 'delayed' && args.workspacePath === WORKSPACE_A) return new Promise<TaskChangesReport>(resolve => {
      const previous = resolveOld;
      resolveOld = () => { previous?.(); resolve(makeReport(id, [file('STALE-WORKSPACE-A.ts', 'added', null, 'STALE A CONTENT\n', 1, 0)])); };
    });
    if (scenario === 'delayed') return Promise.resolve(makeReport(id, [file('fresh-workspace-b.ts', 'added', null, 'FRESH B CONTENT\n', 1, 0)]));
    return Promise.resolve(makeReport(id, ordinaryFiles));
  },
} });

let publishVerification: ((value: string) => void) | undefined;
let checking = false;
const pause = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function until(predicate: () => boolean, message: string) {
  const deadline = performance.now() + 2500;
  while (!predicate() && performance.now() < deadline) await pause();
  assert(predicate(), message);
}
function component() { return document.querySelector<HTMLElement>('[aria-label="任务文件变更"]')!; }
function activate(name: string) {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('header button')).find(item => item.textContent === name);
  assert(button, `Missing fixture button: ${name}`);
  button.click();
}
function currentFile(path: string) {
  return Array.from(component().querySelectorAll<HTMLDetailsElement>('details')).find(item => item.querySelector('[title]')?.getAttribute('title') === path);
}
async function openFile(path: string) {
  await until(() => Boolean(currentFile(path)), `Missing rendered path ${path}`);
  const detail = currentFile(path)!;
  if (!detail.open) detail.querySelector('summary')!.click();
  await until(() => detail.open, `Did not open ${path}`);
  return detail;
}
async function runFocusedChecks() {
  if (checking) return;
  checking = true;
  const outcomes: string[] = [];
  const record = (label: string) => { outcomes.push(`PASS: ${label}`); publishVerification?.(outcomes.join('\n')); };
  publishVerification?.('Running real component browser checks…');
  try {
    activate('ordinary fixture');
    await until(() => Boolean(currentFile('src/modified.ts')) && component().textContent!.includes('+4 / −2'), 'Ordinary report did not settle');
    const added = await openFile('src/added.ts');
    assert(added.querySelectorAll('.task-diff-row.add').length === 2 && added.querySelectorAll('.task-diff-row.del').length === 0, 'Added rows mismatch');
    assert(added.querySelector('[aria-label="新行 1"]') && added.querySelector('[aria-label="新行 2"]'), 'Added line numbers missing');
    const modified = await openFile('src/modified.ts');
    assert(modified.querySelectorAll('.task-diff-row.add').length === 2 && modified.querySelectorAll('.task-diff-row.del').length === 1, 'Modified row counts mismatch');
    const contexts = Array.from(modified.querySelectorAll<HTMLElement>('.task-diff-row.context'));
    const keep = contexts.find(row => row.querySelector('code')?.textContent === 'const keep = 2;');
    const tail = contexts.find(row => row.querySelector('code')?.textContent === 'const tail = 3;');
    assert(keep?.querySelector('[aria-label="原行 3"]') && keep.querySelector('[aria-label="新行 3"]'), 'Middle context 3→3 missing');
    assert(tail?.querySelector('[aria-label="原行 4"]') && tail.querySelector('[aria-label="新行 5"]'), 'Trailing context 4→5 missing');
    assert(modified.textContent!.includes('@@ -1,4 +1,5 @@'), 'Actual hunk coordinates missing');
    const deleted = await openFile('src/deleted.ts');
    assert(deleted.querySelectorAll('.task-diff-row.del').length === 1 && deleted.querySelectorAll('.task-diff-row.add').length === 0, 'Deleted rows mismatch');
    assert(deleted.querySelector('[aria-label="原行 1"]'), 'Deleted original line number missing');
    assert(calls.every(call => call.command === 'list_checkpoints' || call.command === 'get_task_changes'), 'Unexpected non-checkpoint IPC');
    record('non-Git added/modified/deleted rows; +4/−2; context 3→3 and 4→5');

    const viewport = window.innerWidth;
    const select = component().querySelector('select')!.getBoundingClientRect();
    assert(component().scrollWidth <= component().clientWidth + 1 && document.documentElement.scrollWidth <= viewport + 1, 'Component has clipped horizontal layout');
    assert(select.left >= 0 && select.right <= viewport, 'History selector outside narrow viewport');
    for (const count of component().querySelectorAll('.task-change-count')) {
      const rect = count.getBoundingClientRect();
      assert(rect.left >= 0 && rect.right <= viewport, 'File counts clipped');
    }
    record(`narrow layout fits ${viewport}px, with visible paths/counts and scrollable code`);

    activate('missing fixture');
    await until(() => component().textContent!.includes('所选检查点不存在或已被清理'), 'Missing baseline explanation absent');
    assert(!component().textContent!.includes('已记录文件与修改前一致'), 'Missing baseline shown as unchanged');
    record('missing baseline states unsupported comparison, without no-change claim');

    activate('partial fixture');
    await until(() => Boolean(currentFile('assets/unavailable.bin')), 'Partial report absent');
    const unavailable = await openFile('assets/unavailable.bin');
    assert(unavailable.textContent!.includes('二进制内容无法进行文本比较') && unavailable.textContent!.includes('+?'), 'Unavailable reason/unknown counts missing');
    const largePath = 'src/a-very-long-path-to-confirm-the-narrow-review-pane-wraps-cleanly/large.ts';
    const large = await openFile(largePath);
    assert(large.textContent!.includes('行比较超过计算量上限，增删行数未知'), 'Per-file truncation reason absent');
    assert(component().textContent!.includes('已达到比较文件数上限，部分记录未读取'), 'Global truncation reason absent');
    assert(component().scrollWidth <= component().clientWidth + 1, 'Long path overflows narrow component');
    record('unavailable reason, unknown counts, per-file/global truncation, long-path wrapping');

    activate('cap empty fixture');
    await until(() => component().textContent!.includes('100/101'), 'Global cap coverage 100/101 missing');
    assert(component().textContent!.includes('已达到比较文件数上限，部分记录未读取'), 'Global empty cap reason missing');
    assert(!component().textContent!.includes('已记录文件与修改前一致'), 'Empty capped report incorrectly shown as all unchanged');
    record('empty global-cap report shows 100/101 coverage and reason, without complete-unchanged claim');

    activate('history fixture');
    await until(() => component().textContent!.includes('Explicit older project task'), 'Explicit history choices absent');
    const historySelect = component().querySelector<HTMLSelectElement>('select')!;
    assert(historySelect.value === '' && !calls.some(call => call.command === 'get_task_changes'), 'Silently picked newest history');
    assert(component().textContent!.includes('当前任务没有关联的修改前快照'), 'Unlinked task explanation absent');
    historySelect.value = 'older-run';
    historySelect.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => Boolean(currentFile('explicit-older-selection.ts')), 'Explicit older selection did not compare');
    const compared = calls.filter(call => call.command === 'get_task_changes');
    assert(compared.length === 1 && compared[0].runId === 'older-run', 'Compared an unselected task');
    record('history stays unselected; explicit older selection compares only older-run');

    for (const remount of [false, true]) {
      const checkbox = document.querySelector<HTMLInputElement>('header input[type="checkbox"]')!;
      if (checkbox.checked !== remount) { checkbox.click(); await pause(); }
      activate('delayed fixture');
      await until(() => calls.some(call => call.command === 'get_task_changes' && call.workspacePath === WORKSPACE_A), 'Workspace A request not pending');
      activate('Switch to workspace B');
      await until(() => Boolean(currentFile('fresh-workspace-b.ts')), 'Workspace B result did not appear');
      activate('Release old workspace response');
      await pause(80);
      assert(Boolean(currentFile('fresh-workspace-b.ts')) && !component().textContent!.includes('STALE A') && !component().textContent!.includes('STALE-WORKSPACE-A'), 'Late A response overwrote current workspace');
      assert(component().textContent!.includes('Fresh B history'), 'Late A history replaced B selector');
      record(`late workspace A report/history ignored (${remount ? 'Review remount' : 'same component instance'})`);
    }
    publishVerification?.(`${outcomes.join('\n')}\nCOMPLETE: ${outcomes.length} focused browser checks passed`);
  } catch (error) {
    publishVerification?.(`${outcomes.join('\n')}\nFAIL: ${error instanceof Error ? error.message : String(error)}`);
  } finally { checking = false; }
}

function Fixture() {
  const [active, setActive] = useState<Scenario>('ordinary');
  const [workspace, setWorkspace] = useState(WORKSPACE_A);
  const [generation, setGeneration] = useState(0);
  const [remountWorkspace, setRemountWorkspace] = useState(false);
  const [, update] = useState(0);
  const [verification, setVerification] = useState('Waiting for focused UI checks…');
  publishVerification = setVerification;
  useEffect(() => { const timer = setTimeout(() => void runFocusedChecks(), 300); return () => clearTimeout(timer); }, []);
  updateCalls = () => update(value => value + 1);
  const choose = (value: Scenario) => {
    scenario = value; phase = 'workspace A'; calls.length = 0; resolveOld = undefined;
    setWorkspace(WORKSPACE_A); setActive(value); setGeneration(value => value + 1);
  };
  const runId = active === 'history' ? undefined : active === 'delayed' ? 'shared-run' : active === 'missing' ? 'missing-run' : active === 'partial' ? 'partial-run' : 'ordinary-run';
  return <main style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100vh', width: '100%', maxWidth: 404, margin: '0 auto' }}>
    <IconSprite />
    <pre aria-label="Focused UI verification results" style={{ flex: 'none', maxHeight: 180, overflow: 'auto', fontSize: 10, whiteSpace: 'pre-wrap', padding: 6 }}>{verification}</pre>
    <header style={{ flex: 'none', padding: '8px 10px', fontSize: 12 }}>
      <h1 style={{ fontSize: 15, marginBottom: 6 }}>Task changes synthetic browser fixture</h1>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {(['ordinary', 'missing', 'partial', 'history', 'delayed'] as const).map(value => <button className="btn" key={value} onClick={() => choose(value)}>{value} fixture</button>)}
        <button className="btn" onClick={() => { phase = 'workspace B'; setWorkspace(WORKSPACE_B); }}>Switch to workspace B</button>
        <button className="btn" onClick={() => { resolveOld?.(); resolveOld = undefined; phase = 'old response released'; update(value => value + 1); }}>Release old workspace response</button>
        <button className="btn" onClick={() => choose('global-cap-empty')}>cap empty fixture</button>
      </div>
      <label style={{ display: 'block', marginTop: 6 }}><input type="checkbox" checked={remountWorkspace} onChange={event => setRemountWorkspace(event.target.checked)} /> Remount on workspace switch as Review does</label>
      <p>Scenario: {active} · {phase}</p>
      <p>Workspace: {workspace}</p>
    </header>
    <TaskChanges key={`${generation}:${remountWorkspace ? workspace : ''}`} workspacePath={workspace} checkpointRunId={runId} revision={0} />
    <details style={{ flex: 'none', maxHeight: 150, overflow: 'auto', padding: '4px 10px', fontSize: 10 }}>
      <summary>IPC call log ({calls.length})</summary>
      <pre aria-label="Synthetic IPC calls" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(calls, null, 2)}</pre>
    </details>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
