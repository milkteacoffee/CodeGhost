import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { RightPanel } from '../components/RightPanel';
import { Shell } from '../App';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { IconSprite } from '../components/Icons';
import { Toast } from '../components/Toast';
import { hydratePersistentKv } from '../api/persistentKv';
import type { GitFileStatus } from '../api/git';
import '../design.css';

const workspace = 'D:/git-review-isolated-fixture';
const initialFiles: GitFileStatus[] = Array.from({ length: 36 }, (_, index) => ({
  path: index === 0 ? 'doc/设计说明.md' : `src/file-${index}.ts`,
  status: index === 0 ? 'modified' : 'untracked', staged: false, unstaged: true,
}));
const wire = { files: structuredClone(initialFiles), calls: [] as { command: string; args: Record<string, unknown> }[],
  hold: false, fail: false, active: true, variant: 'normal', history: false, source: 'git' as 'git' | 'task' | 'task-git', fileReadFailure: false, shell: false };
const waiting: (() => void)[] = [];
let remount: (() => void) | undefined;
const backendInvoke = window.__TAURI_INTERNALS__?.invoke;
Object.assign(window, { __TAURI_INTERNALS__: { ...window.__TAURI_INTERNALS__, invoke: async (command: string, args: Record<string, unknown> = {}) => {
  wire.calls.push({ command, args });
  if (command === 'git_status' && wire.source === 'task') return { success: false, error: 'Not a git repository in the active workspace' };
  if (command === 'read_file') {
    if (wire.hold) await new Promise<void>(resolve => waiting.push(resolve));
    return wire.fileReadFailure ? { success: false, error: '合成文件读取失败' } : { success: true, data: 'full contents ' + args.path + '\nexport const value = 1;\n' };
  }
  if (command === 'get_task_changes') return { runId: 'task-fixture', comparison: 'checkpoint-to-current', baselineStatus: 'available',
    files: [{ path: 'src/task.ts', status: 'modified', before: 'old task\n', after: 'new task\n', additions: 1, deletions: 1, truncated: false, reason: null },
      { path: 'src/removed.ts', status: 'deleted', before: 'removed task\n', after: null, additions: 0, deletions: 1, truncated: false, reason: null }],
    recordedFiles: 2, comparedFiles: 2, unchangedFiles: 0, additions: 1, deletions: 2, countsExact: true, truncated: false, coverage: 'recorded-paths-only',
    limitation: '仅比较记录路径', reason: null, reviewTargets: [{ path: 'src/task.ts', fingerprint: 'task-fixture-fingerprint' }, { path: 'src/removed.ts', fingerprint: 'task-fixture-removed' }] };
  if (command === 'git_status') return { success: true, data: { branch: 'main', files: structuredClone(wire.files), is_clean: false } };
  if (command === 'git_diff' || command === 'git_diff_hunks') {
    const fail = wire.fail || wire.variant === (command === 'git_diff' ? 'diff-failure' : 'hunk-failure');
    if (wire.hold) await new Promise<void>(resolve => waiting.push(resolve));
    if (fail) return { success: false, error: '合成差异读取失败' };
    let patch = `diff --git a/${args.filePath} b/${args.filePath}\n--- a/${args.filePath}\n+++ b/${args.filePath}\n@@ -1 +1 @@\n-before\n+${args.staged ? 'index' : 'after'} ${args.filePath}\n`;
    if (wire.variant === 'huge') patch = Array.from({ length: 1501 }, (_, index) => '+line-' + index).join(String.fromCharCode(10));
    if (wire.variant === 'empty') return { success: true, data: command === 'git_diff' ? '' : [] };
    return { success: true, data: command === 'git_diff' ? patch : [{ index: 0, header: '@@ -1 +1 @@', preview: String(args.filePath),
      patch, fingerprint: 'fixture-fingerprint', additions: 1, deletions: 1 }] };
  }
  if (command === 'git_list_commits' && wire.history) return { success: true, data: [
    { hash: 'fixture-hash', shortHash: 'fixture', subject: '独立测试提交', author: 'Fixture', date: '2026-11-11T00:00:00Z', refs: 'HEAD -> main' },
    { hash: 'fixture-second', shortHash: 'second', subject: '历史测试提交', author: 'Fixture', date: 'invalid-date', refs: '' },
  ] };
  if (command === 'git_commit') { wire.files = wire.files.filter(file => file.unstaged); return { success: true, data: 'fixture-commit' }; }
  if (command === 'git_push') return { success: true, data: 'fixture local-only push' };
  if (['git_stage_file', 'git_discard_unstaged_file', 'git_accept_hunk', 'git_reject_hunk'].includes(command)) {
    wire.files = wire.files.flatMap(file => file.path !== args.filePath ? [file]
      : ['git_stage_file', 'git_accept_hunk'].includes(command) ? [{ ...file, staged: true, unstaged: false }] : []);
    return { success: true, data: 'fixture-success' };
  }
  if (command === 'list_checkpoints') return wire.source === 'git' ? [] : [{ runId: 'task-fixture', createdAt: '2026-11-11T00:00:00Z', label: '独立任务快照', fileCount: 2, totalBytes: 40 }];
  if (backendInvoke) return backendInvoke(command, args);
  throw new Error('Unexpected Git fixture IPC: ' + command);
} } });
const fixture = { wire,
  reset(options: Partial<Pick<typeof wire, 'hold' | 'fail' | 'active' | 'variant' | 'history' | 'source' | 'fileReadFailure' | 'shell'>> = {}) {
    waiting.splice(0).forEach(resolve => resolve());
    wire.files = structuredClone(initialFiles); wire.calls.length = 0;
    Object.assign(wire, { hold: false, fail: false, active: true, variant: 'normal', history: false, source: 'git', fileReadFailure: false, shell: false }, options); remount?.();
  },
  release() { wire.hold = false; waiting.splice(0).forEach(resolve => resolve()); },
};
Object.assign(window, { __gitReviewFixture: fixture });
declare global { interface Window { __gitReviewFixture: typeof fixture } }
await hydratePersistentKv();
setAutoUpdateCheck(false);

export function Fixture() {
  const dispatch = useAppDispatch();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    remount = () => setGeneration(value => value + 1);
    dispatch({ type: 'UPSERT_BACKGROUND_SESSION', payload: { id: 'git-ui', title: '独立Git审查', workspacePath: workspace,
      workspaceKind: 'project', status: 'err', model: 'fixture', time: '10:00', badge: ['err', '失败'], meta: '', chips: [], files: [], messages: wire.source === 'git' ? [{ t: 'user', text: '审查独立测试文件', time: '10:00' }] : [{ t: 'activity', checkpointRunId: 'task-fixture', taskWorkspacePath: workspace, time: '10:00' }] } });
    dispatch({ type: 'SET', payload: { mode: 'work', sessionId: 'git-ui', reviewTab: wire.source === 'git' ? 'git' : 'changes', reviewCollapsed: false, sidebarCollapsed: false } });
    Object.assign(window.__gitReviewFixture, { dispatch });
    return () => { remount = undefined; };
  }, [dispatch, generation]);
  if (wire.shell) { return <Shell />; }
  return <main id="app" className="body" data-theme="dark" style={{ height: '100vh', display: 'flex', flexDirection: 'row', padding: 20, justifyContent: 'flex-end' }}>
    <IconSprite /><section className="chat" style={{ padding: 20 }}><h1>对话区域（独立夹具）</h1><textarea aria-label="并排对话输入" /></section><aside className="review-column" data-fixture-generation={generation} style={{ display: 'flex', flexDirection: 'column', height: '100%', width: 320, flexBasis: 320 }}>
      <RightPanel key={generation} active={wire.active} /><div style={{ height: 140, flex: 'none' }}>编码精灵区域（合成占位）</div>
    </aside><Toast />
  </main>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
