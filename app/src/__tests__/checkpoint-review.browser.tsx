import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TaskChanges } from '../components/TaskChanges';
import { Review } from '../components/Review';
import { IconSprite } from '../components/Icons';
import { Chat } from '../components/Chat';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { Toast } from '../components/Toast';
import { hydratePersistentKv } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { backgroundWork } from '../api/backgroundWork';
import { workspaceAdmission, type WorkspaceLease } from '../api/workspaceAdmission';
import type { CheckpointReviewTarget } from '../api/checkpointReview';
import type { TaskChangesReport, TaskFileChange } from '../api/taskChanges';
import '../design.css';

const workspace = 'D:/checkpoint-review-desktop-fixture';
const files: TaskFileChange[] = [
  { path: 'src/main.ts', status: 'modified', before: 'const value = 1;\n', after: 'const value = 2;\n', additions: 1, deletions: 1, truncated: false, reason: null },
  { path: 'src/new.ts', status: 'added', before: null, after: 'export const created = true;\n', additions: 1, deletions: 0, truncated: false, reason: null },
  { path: 'src/deleted.ts', status: 'deleted', before: 'original\r\n', after: null, additions: 0, deletions: 1, truncated: false, reason: null },
];
const paths = [...files.map(file => file.path), 'src/unchanged.ts'];
const wire = { calls: [] as Array<{ command: string; args: Record<string, unknown> }>, resolved: new Set<string>(), version: 1, fail: false, failAsText: false, hold: false, stopCount: 0, partial: false, cleanupWarning: false, omitMetadata: false, checkpointVisible: true };
let releaseReview: (() => void) | undefined;
let finishWork: (() => void) | undefined;
let workspaceLease: WorkspaceLease | undefined;
let renderFixture: (() => void) | undefined;
let clearToast: (() => void) | undefined;
let remountFixture: (() => void) | undefined;
let patchChatStatus: ((status: 'run' | 'done') => void) | undefined;
let refreshChat: (() => void) | undefined;
const backendInvoke = window.__TAURI_INTERNALS__?.invoke;
const fingerprint = (value: number) => 'sha256:' + String(value).repeat(64);
const target = (path: string): CheckpointReviewTarget => ({ path, beforeFingerprint: path === 'src/new.ts' ? 'missing' : fingerprint(1), currentFingerprint: path === 'src/deleted.ts' ? 'missing' : fingerprint(wire.version + 1) });
const remaining = () => paths.filter(path => !wire.resolved.has(path));
const summary = () => ({ runId: 'review-run', createdAt: '2026-11-11T00:00:00Z', label: '文件首次修改前', fileCount: remaining().length, paths: remaining(), totalBytes: 40 });
function report(): TaskChangesReport {
  const changed = files.filter(file => !wire.resolved.has(file.path));
  return { runId: 'review-run', comparison: 'checkpoint-to-current', baselineStatus: 'available',
    files: wire.partial ? changed.map((file, index) => index === 0 ? { ...file, status: 'unavailable', before: null, after: null, additions: null, deletions: null, reason: '文件不可读取' } : file) : changed,
    recordedFiles: remaining().length, comparedFiles: remaining().length - (wire.partial ? 1 : 0), unchangedFiles: remaining().includes('src/unchanged.ts') ? 1 : 0,
    additions: changed.reduce((total, file) => total + (file.additions || 0), 0), deletions: changed.reduce((total, file) => total + (file.deletions || 0), 0), countsExact: !wire.partial, truncated: wire.partial, coverage: 'recorded-paths-only',
    limitation: '仅比较所选任务记录路径；保留不等于Git提交，撤销不覆盖查看后发生的新变化。',
    reason: remaining().length ? null : '本次任务的已记录改动已完成审查',
    reviewTargets: remaining().filter(path => !wire.partial || path !== 'src/main.ts').map(target),
  };
}
Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
  wire.calls.push({ command, args });
  if (command === 'list_checkpoints') return wire.checkpointVisible ? [summary()] : [];
  if (command === 'get_task_changes') return report();
  if (['get_workspace_info', 'set_workspace_root', 'authorize_workspace'].includes(command)) return { path: workspace, name: '独立审查测试项目', has_git: false };
  if (command !== 'review_checkpoint') {
    if (backendInvoke) return backendInvoke(command, args);
    throw new Error('Unexpected fixture IPC: ' + command);
  }
  if (wire.hold) await new Promise<void>(resolve => { releaseReview = resolve; });
  if (wire.fail) { if (wire.failAsText) throw '模拟原生文本错误'; throw new Error('模拟文件权限失败，请检查后重试'); }
  const selection = args.targets as CheckpointReviewTarget[];
  if (selection.some(item => item.currentFingerprint !== target(item.path).currentFingerprint)) throw new Error('文件在查看差异后已变化，未覆盖新内容，请刷新后重新确认');
  selection.forEach(item => wire.resolved.add(item.path));
  return { runId: args.runId, action: args.action, paths: selection.map(item => item.path), remaining: remaining().length ? summary() : null, cleanupWarnings: wire.cleanupWarning ? ['模拟旧备份清理受限'] : [] };
} } });
function finish() { workspaceLease?.release(); workspaceLease = undefined; finishWork?.(); finishWork = undefined; renderFixture?.(); }
const fixture = { wire,
  reset() { finish(); clearToast?.(); Object.assign(wire, { version: 1, fail: false, failAsText: false, hold: false, stopCount: 0, partial: false, cleanupWarning: false, omitMetadata: false, checkpointVisible: true }); wire.calls.length = 0; wire.resolved.clear(); remountFixture?.(); },
  chatStatus(status: 'run' | 'done') { patchChatStatus?.(status); },
  refreshChat() { refreshChat?.(); },
  run() { workspaceLease = workspaceAdmission.acquire(workspace, false); finishWork = backgroundWork.begin({ kind: 'conversation', title: '独立测试任务', workspacePath: workspace }, () => { wire.stopCount++; }); },
  finish,
  release() { wire.hold = false; releaseReview?.(); releaseReview = undefined; },
  mutate() { wire.version++; },
};
Object.assign(window, { __checkpointFixture: fixture });
declare global { interface Window { __checkpointFixture: typeof fixture } }
await hydratePersistentKv();
setAutoUpdateCheck(false);

export function ChatController() {
  const dispatch = useAppDispatch();
  useEffect(() => {
    patchChatStatus = status => dispatch({ type: 'UPDATE_SESSION', payload: { id: 'checkpoint-chat', patch: { status } } });
    refreshChat = () => dispatch({ type: 'BUMP_WORKSPACE' });
    dispatch({ type: 'UPSERT_BACKGROUND_SESSION', payload: { id: 'checkpoint-chat', title: '独立文件审查任务', model: 'fixture-model', time: '10:00', status: 'done', badge: ['done', '已完成'], meta: '合成审查接线', chips: [], files: [], workspacePath: workspace, workspaceKind: 'project', messages: [
      { t: 'user', text: '修改独立测试文件', time: '10:00' },
      { t: 'activity', checkpointRunId: 'review-run', taskWorkspacePath: wire.omitMetadata ? undefined : workspace, runId: wire.omitMetadata ? undefined : 'chat-run', time: '10:01' },
    ] } });
    dispatch({ type: 'SET', payload: { mode: 'work', sessionId: 'checkpoint-chat', model: 'fixture-model', reviewCollapsed: false, reviewTab: 'changes' } });
    return () => { patchChatStatus = undefined; refreshChat = undefined; };
  }, [dispatch]);
  return null;
}

export function Fixture() {
  const state = useAppState(['workspaceRevision']);
  const dispatch = useAppDispatch();
  const [revision, setRevision] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [readOnly, setReadOnly] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [showReview, setShowReview] = useState(false);
  useEffect(() => {
    clearToast = () => dispatch({ type: 'SET', payload: { toast: '' } });
    renderFixture = () => setRevision(value => value + 1);
    remountFixture = () => { setRevision(value => value + 1); setGeneration(value => value + 1); };
    return () => { renderFixture = undefined; remountFixture = undefined; clearToast = undefined; };
  }, []);
  return <main id="app" data-theme="dark" style={{ height: '100vh', display: 'flex', flexDirection: 'column', padding: 20, gap: 12 }}>
    <IconSprite />
    <header style={{ display: 'flex', gap: 12 }}><h1 style={{ fontSize: 18 }}>任务变更审查 · 独立桌面夹具</h1><button type="button" className="btn" onClick={() => setGeneration(value => value + 1)}>重新打开审查</button><button type="button" className="btn" onClick={() => setReadOnly(value => !value)}>切换归档状态</button><button type="button" className="btn" onClick={() => setShowChat(value => !value)}>切换真实聊天</button><button type="button" className="btn" onClick={() => setShowReview(value => !value)}>切换真实审查栏</button></header>
    <div style={{ flex: 1, minHeight: 0, display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
    {showChat && <div style={{ flex: 1, minWidth: 0, display: 'flex' }}><ChatController /><Chat /></div>}
    <aside className="right-review-view" style={{ minHeight: 0, display: 'flex', flexDirection: 'column', width: 520, maxWidth: '100%', alignSelf: 'stretch', flex: 1, border: '1px solid var(--hairline)' }}>
      {showReview ? <Review /> : <TaskChanges key={generation} workspacePath={workspace} checkpointRunId="review-run" revision={revision + state.workspaceRevision} readOnly={readOnly} onReviewed={() => dispatch({ type: 'BUMP_WORKSPACE' })} />}
      <div id="review-file-dock" className="review-file-dock" />
    </aside>
    </div><Toast />
  </main>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
