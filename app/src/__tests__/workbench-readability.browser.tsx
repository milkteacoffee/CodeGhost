import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import { getAgentSettings, saveAgentSettings, newCustomAgent } from '../api/agentSettings';
import { sessionToMarkdown } from '../api/sessionExport';
import '../design.css';
import '../globals.css';

const workspace = 'D:/fixture/CodeGhost-desktop-long-project-name';
const sidebarFlow = new URLSearchParams(location.search).has('sidebar-flow');
const unified = new URLSearchParams(location.search).has('unified');
const native = { dialog: null as string | null, dialogError: false, denied: false, defer: false,
  resolvePending: null as null | (() => void), initialTheme: '' };
Object.assign(window, { sidebarFlowNative: native });
const model = 'synthetic-long-model-name-for-desktop-layout';
const files = [
  { path: 'frontend/electron/provider-audio-signature-integrity.test.ts', additions: 90, deletions: 0 },
  { path: 'frontend/src/features/extremely-long-folder-name/nested/project-context/provider.ts', additions: 6, deletions: 5 },
].map(file => ({ ...file, status: 'modified', before: 'old\n', after: 'new\n', truncated: false, reason: null }));
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if ((sidebarFlow || unified) && command === 'plugin:dialog|open') {
    if (native.dialogError) throw new Error('合成目录选择失败');
    return native.dialog;
  }
  if (unified && command === 'read_session_file') return sessionToMarkdown({ ...base, id: 'import-fixture', title: '导入的合成记录',
    status: 'done', badge: ['done', '完成'], workspaceKind: 'default', messages: [{ t: 'user', text: '导入的合成正文' }] });
  if (sidebarFlow && ['get_workspace_info', 'authorize_workspace', 'set_workspace_root'].includes(command)) {
    const path = String(args?.path || workspace);
    if (native.denied && command === 'set_workspace_root') throw new Error('合成目录拒绝访问');
    const info = { path, name: path.split('/').pop(), branch: 'main', has_git: !path.endsWith('/Chats') };
    if (native.defer && command === 'set_workspace_root') return new Promise(resolve => { native.resolvePending = () => resolve(info); });
    return info;
  }
  if (command === 'list_checkpoints') return [{ runId: 'visual-run', label: '本轮修改', createdAt: '2026-11-25T14:00:00Z', fileCount: 2, totalBytes: 16, paths: files.map(file => file.path) }];
  if (command === 'get_task_changes') return { runId: 'visual-run', comparison: 'checkpoint-to-current', baselineStatus: 'available', files,
    recordedFiles: 2, comparedFiles: 2, unchangedFiles: 0, additions: 96, deletions: 5, countsExact: true, truncated: false,
    coverage: 'recorded-paths-only', limitation: '仅合成记录文件', reason: null, reviewTargets: [] };
  if (command === 'git_status') return { success: true, data: { branch: 'main', files: files.map(file => ({ path: file.path, status: 'modified', staged: false, unstaged: true })), is_clean: false } };
  if (/^(?:review_checkpoint|git_(?:stage|discard|accept|reject|commit|push))/.test(command)) throw new Error('可读性检查禁止写入项目或Git');
  return original(command, args);
};
window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
await hydratePersistentKv();
saveProviderOverride('openai', { enabled: true, models: [model], flagshipModel: model });
saveAgentSettings({ ...getAgentSettings(), customAgents: [{ ...newCustomAgent(), name: '合成文档助手', enabled: true }] });
const base = { model, time: '2026-11-25 14:00', createdAt: '2026-11-25T14:00:00Z', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], workspaceKind: 'project', workspacePath: workspace };
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [
  { ...base, id: 'visual', title: '阅读当前项目并核对实现与验证结果', messages: [
    { t: 'user', text: '整理项目文档，并核对资料来源。', time: '14:00' },
    { t: 'agent', text: '已整理文档入口，验证结果请在执行详情中查看。\n\n- 根本修复：补齐 `workspace_changes.complete: false` 的检查。\n- **强调词**应当与正文区分。', runId: 'visual-run', checkpointRunId: 'visual-run', taskWorkspacePath: workspace,
      verification: { status: 'failed' }, artifacts: [{ id: 'check', kind: 'verification', title: '合成检查', status: 'failed' }] }] },
  { ...base, id: 'normal', title: '未选中的项目会话：检查文档入口', messages: [] },
  { ...base, id: 'ordinary', title: '普通会话：说明使用步骤', workspaceKind: 'default', workspacePath: undefined, messages: [] },
  ...(unified ? [{ ...base, id: 'archived-fixture', title: '归档记录：仅在点击后打开', archivedAt: '2026-11-25T14:00:00Z',
    messages: [{ t: 'user', text: '归档中的合成正文' }] }] : []),
] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'openai', model, sidebarCollapsed: false,
  reviewCollapsed: false, themeMode: sidebarFlow ? 'custom' : 'dark', themeColor: '#ff00ff',
  defaultWorkspacePath: sidebarFlow ? 'D:/fixture/Chats' : workspace, recentWorkspacePaths: [workspace] }));
setAutoUpdateCheck(false); await flushPersistentKv();
const fixture = { ready: false, dispatch: (_: unknown) => {}, snapshot: undefined as undefined | ReturnType<typeof useAppSnapshot> };
Object.assign(window, { composerNoise: fixture });
export function Controller() {
  const dispatch = useAppDispatch(); const state = useAppSnapshot();
  useEffect(() => { if (!unified) dispatch({ type: 'SET', payload: { sessionId: 'visual', workspacePath: workspace } }); }, [dispatch]);
  useEffect(() => { fixture.ready = unified || state().sessionId === 'visual'; fixture.dispatch = dispatch as typeof fixture.dispatch; fixture.snapshot = state; native.initialTheme ||= state().themeMode; }, [dispatch, state]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
