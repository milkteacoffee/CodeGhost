import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ContinuationCheckpointHistory } from '../components/ContinuationCheckpointHistory';
import { McpRecoverySettings } from '../components/McpRecoverySettings';
import { LocalComponentReport } from '../components/LocalComponentSettings';
import { ContinuationCheckpoints } from '../api/continuationCheckpoint';
import { recoveryServer } from './mcp-recovery-fixture';
import { codeModeTrustIdentity } from '../api/mcpCodeMode';
import '../design.css';
import '../globals.css';

const disk = new Map<string, string>();
const checkpoints = new ContinuationCheckpoints('synthetic', 'D:/synthetic', {
  async read(key) { return disk.get(key) ?? null; },
  async exchange(key, expected, value) { if ((disk.get(key) ?? null) !== expected) return { swapped: false }; disk.set(key, value); return { swapped: true }; },
});
await checkpoints.open();
for (let index = 0; index < 3; index++) checkpoints.enqueue({ version: 1, sessionId: 'synthetic', workspace: 'D:/synthetic', taskId: 'task-' + index, edits: [], commands: [] });
await checkpoints.flush();
let failLoad = false;
let pendingLoad: (() => void) | undefined;
let holdLoad = false;
const load = async () => {
  if (holdLoad) await new Promise<void>(resolve => { pendingLoad = resolve; });
  if (failLoad) throw new Error('合成读取失败');
  return checkpoints.history();
};
export function Fixture() {
  const [server, setServer] = useState(recoveryServer);
  const [selected, setSelected] = useState('');
  const [session, setSession] = useState(0);
  const [blocked, setBlocked] = useState(false);
  return <main>
    <h1>任务恢复测试</h1>
    <ContinuationCheckpointHistory key={session} sessionId={'synthetic-' + session} workspace="D:/synthetic" load={load}
      onSelect={id => { if (blocked) return false; setSelected('/resume checkpoint:' + id); return true; }} />
    <output aria-label="恢复草稿">{selected}</output>
    <button onClick={() => setSession(value => value + 1)}>切换会话</button>
    <button onClick={() => setBlocked(value => !value)}>切换草稿保护</button>
    <button onClick={() => { failLoad = !failLoad; }}>切换读取失败</button>
    <button onClick={() => { holdLoad = true; }}>延迟读取</button>
    <button onClick={() => { holdLoad = false; pendingLoad?.(); }}>释放读取</button>
    <section aria-label="合成MCP恢复配置">
      <McpRecoverySettings key={server.id} server={server} onChange={patch => setServer(current => ({ ...current, ...patch }))} />
      <button onClick={() => setServer(current => ({ ...current, endpoint: 'changed' }))}>更改连接</button>
      <button onClick={() => setServer(current => ({ ...current, codeModeTrustDigest: codeModeTrustIdentity(current), codeModeReadOnlyTools: ['deployment_status'] }))}>重新信任只读工具</button>
      <output aria-label="已保存恢复映射">{JSON.stringify(server.operationRecovery)}</output>
    </section>
    <LocalComponentReport state={{ status: 'ready', report: { workspacePath: '', components: [], warnings: [], checkedDirectories: 0, omittedDirectories: 0 } }} />
  </main>;
}
const app = document.createElement('div'); app.id = 'app'; app.dataset.theme = 'dark'; document.body.append(app);
createRoot(app).render(<Fixture />);
