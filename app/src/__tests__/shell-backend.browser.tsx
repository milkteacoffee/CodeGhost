import { createRoot } from 'react-dom/client';
import { ShellBackendSettings } from '../components/ShellBackendSettings';
import type { ShellBackend, ShellBackendStatus } from '../api/shellBackend';
import '../design.css';
import '../globals.css';

let state: ShellBackendStatus = { config: { backend: 'local' }, runs: [] };
const calls: { command: string; args: Record<string, unknown> }[] = [];
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command === 'shell_backend_status') return structuredClone(state);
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
Object.assign(window, { __shellFixture: { calls: () => calls, state: () => state, pending: () => {
  state.runs = [{ name: 'codeghost-' + 'a'.repeat(32), state: 'unknown', createdAt: 1, timeoutSecs: 120, exitCode: null, cleanupComplete: false }];
  revision++; render();
} } });
render();
