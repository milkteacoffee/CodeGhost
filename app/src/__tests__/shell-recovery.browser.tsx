import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ShellRecoverySettings } from '../components/ShellRecoverySettings';
import { shellServer } from './shell-recovery-fixture';
import type { McpServerConfig } from '../api/agentSettings';
import { DEFAULT_APPEARANCE, resolveAppearance } from '../api/appearance';
import '../design.css';
import '../globals.css';
import '../components/agent-skills-workspace.css';
import '../components/settings-architecture.css';
export function Fixture() {
  const [server, setServer] = useState<McpServerConfig>(() => ({ ...shellServer(), shellRecovery: [] }));
  const [saves, setSaves] = useState(0);
  useEffect(() => { Object.assign(window, { __shellFixture: {
    snapshot: () => ({ server, saves }), connection: () => setServer(value => ({ ...value, endpoint: 'changed-synthetic-endpoint' })),
    theme: (theme: 'dark' | 'light') => { const app = document.getElementById('app')!; app.dataset.theme = theme;
      for (const [key, value] of Object.entries(resolveAppearance({ ...DEFAULT_APPEARANCE, themeMode: theme }, true))) app.style.setProperty(key, value); },
  } }); }, [server, saves]);
  return <main className="skills-workspace" style={{ padding: 24, maxWidth: 900, height: 'auto', fontFamily: 'var(--font-ui)', fontSize: 'var(--text-control)', lineHeight: 1.6, color: 'var(--ink)' }}><section className="skill-detail-form" aria-label="Shell 恢复设置测试">
    <ShellRecoverySettings server={server} onChange={patch => { setServer(value => ({ ...value, ...patch })); setSaves(value => value + 1); }} />
  </section></main>;
}
createRoot(document.getElementById('app')!).render(<Fixture />);
