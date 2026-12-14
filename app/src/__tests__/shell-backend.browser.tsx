import { createRoot } from 'react-dom/client';
import { ShellBackendSettings } from '../components/ShellBackendSettings';
import { ModalApproval } from '../components/ModalApproval';
import { LocalFileTree } from '../components/LocalFileTree';
import { commandApproval, processApproval } from '../api/commandBoundary';
import type { ShellBackend, ShellBackendStatus } from '../api/shellBackend';
import '../design.css';
import '../globals.css';
import '../styles/workspace-six.css';
import '../styles/desktop.css';

let state: ShellBackendStatus = { config: { backend: 'local' }, runs: [] };
const calls: { command: string; args: Record<string, unknown> }[] = [];
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command === 'shell_backend_status') return structuredClone(state);
  if (command === 'shell_backend_release_conflict') {
    const target = state.runs.find(run => run.name === args.name && run.containerId === args.id && run.startConflict);
    if (!target) throw new Error('目标不一致');
    target.cleanupComplete = true;
    return;
  }
  if (command === 'shell_backend_prepare') return { backend: 'container', ...(args.proposal as object), sha256: 'b'.repeat(64) };
  if (command === 'shell_backend_save') { state = { ...state, config: args.config as ShellBackend }; return; }
  if (command === 'shell_backend_reconcile') {
    if (args.stop) state.runs = state.runs.map(run => ({ ...run, state: 'exited', exitCode: 137, cleanupComplete: true }));
    return structuredClone(state.runs);
  }
  throw new Error('unexpected IPC ' + command);
} } });
const root = createRoot(document.getElementById('app')!);
let revision = 0;
const render = () => root.render(<main className="settings-workspace modal-settings cg-settings-system" style={{ padding: 20, maxWidth: 850, height: '100vh', overflow: 'auto' }}>
  <ShellBackendSettings key={revision}/></main>);
let approvals = 0;
let rejections = 0;
function fileMenu() {
  const entry = { name: 'main.ts', path: 'main.ts', directory: false };
  root.render(<LocalFileTree directory={{ path: '', entries: [entry], omitted: false }}
    cache={{}} expanded={new Set()} selected="" root="D:/fixture" disabled={false}
    onOpen={() => { throw new Error('申请文件菜单不能打开文件'); }}
    onMenu={(event, item) => {
      event.preventDefault();
      calls.push({ command: 'fixture-menu', args: { path: item.path } });
    }} />);
}
function preview(kind: 'container' | 'node' | 'legacy' | 'process') {
  const project = 'D:/fixture/' + 'project'.repeat(15);
  const description = kind === 'process' ? processApproval('启动测试服务') : commandApproval({
    ticket: 'e'.repeat(64), directory: project + '/scripts',
    environment: kind === 'container' ? 'Docker · 无网络 · sha256:' + 'b'.repeat(64) : '测试宿主',
    boundary: kind === 'legacy' ? undefined : { kind, root: project, timeoutSecs: 40 },
  }, '执行测试命令');
  root.render(<ModalApproval key={kind} pending={{ ...description, highRisk: true, mandatory: true,
    toolName: kind === 'process' ? 'start_process' : 'exec_command', detail: 'node --test tests/unit.mjs' }}
    onApprove={() => { approvals++; }} onReject={() => { rejections++; render(); }} />);
}
Object.assign(window, { __shellFixture: { preview, fileMenu, decisions: () => [approvals, rejections], calls: () => calls, state: () => state, pending: (conflict = false) => {
  state.runs = [{ name: 'codeghost-' + 'a'.repeat(32), state: 'unknown', startConflict: conflict, containerId: 'c'.repeat(64),
    createdAt: 1, timeoutSecs: 120, exitCode: null, cleanupComplete: false }];
  revision++; render();
} } });
render();
