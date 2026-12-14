import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CodingCompanion } from '../components/CodingCompanion';
import DesktopCompanion from '../components/DesktopCompanion';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { IconSprite } from '../components/Icons';
import { agentActivities, type ActivityPhase, type RunActivityHandle } from '../api/agentActivity';
import { COMPANION_CHARACTERS } from '../data/companionAppearance';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';
import '../design.css';

let run: RunActivityHandle | undefined;
Object.assign(window, { companionFixture: {
  begin: () => { run = agentActivities.begin('fixture', 'D:/Fixture/Project'); },
  phase: (phase: ActivityPhase) => run?.publish({ phase, detail: '合成任务状态 · 不操作文件' }),
  finish: (phase: 'done' | 'attention' | 'error' | 'stopped') => run?.finish(phase, '合成任务结束'),
  fail: () => {
    const tool = { name: 'execute_command', arguments: { command: 'synthetic' } };
    run?.toolStarted(tool); run?.toolFinished(tool, { success: false, error: '合成指令失败' });
  },
} });
export function Fixture() {
  const [project, setProject] = useState(true);
  const [desktop, setDesktop] = useState(false);
  return <main id="app" data-theme="dark" style={{ display: 'block', flex: 'none', height: 'auto', overflow: 'visible', padding: 24, minHeight: '100vh', background: 'var(--surface-1)', color: 'var(--ink)' }}>
    <IconSprite />
    <button onClick={() => setProject(value => !value)}>切换项目身份</button>
    <button onClick={() => setDesktop(value => !value)}>切换桌面预览</button>
    <div style={{ width: 300, margin: '0 auto' }}><CodingCompanion sessionKey="fixture" projectPath={project ? 'D:/Fixture/Project' : ''} /></div>
    {desktop && <DesktopCompanion />}
    <div id="companion-contact-sheet" style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 12, marginTop: 40 }}>
      {COMPANION_CHARACTERS.flatMap(character => COMPANION_PREVIEW_PHASES.map(phase => <section key={character.id + phase} style={{ textAlign: 'center' }}>
        <CodeGhostSprite phase={phase} character={character.id} accessory="scarf" motion={true} />
        <span>{character.name} · {phase}</span>
      </section>))}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
