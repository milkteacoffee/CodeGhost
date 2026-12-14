import { StrictMode, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { CompanionCharacter } from '../components/CompanionCharacter';
import { CodingCompanion } from '../components/CodingCompanion';
import DesktopCompanion from '../components/DesktopCompanion';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { companionProjection } from '../lib/companionRotation';
import { COMPANION_CHARACTERS } from '../data/companionAppearance';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';
import type { ActivityPhase } from '../api/agentActivity';
import '../design.css';
import '../components/codeghost-sprite.css';
import '../components/coding-companion.css';

export function Fixture() {
  const [motion, setMotion] = useState(true);
  const [mounted, setMounted] = useState(true);
  const [desktop, setDesktop] = useState(false);
  const [pats, setPats] = useState(0);
  const [phase, setPhase] = useState<ActivityPhase>('idle');
  return <main id="app" data-theme="dark" style={{ display: 'block', flex: 'none', height: 'auto',
    overflow: 'visible', padding: 24, minHeight: '100vh', background: 'var(--surface-1)', color: 'var(--ink)' }}>
    <header><button onClick={() => setMotion(value => !value)}>切换实验动画</button>
      <button onClick={() => setMounted(value => !value)}>切换实验挂载</button>
      <button onClick={() => setDesktop(value => !value)}>切换桌面预览</button>
      <select aria-label="实验工作阶段" value={phase} onChange={event => setPhase(event.target.value as ActivityPhase)}>
        {COMPANION_PREVIEW_PHASES.map(item => <option key={item}>{item}</option>)}
      </select><output id="pat-count">{pats}</output></header>
    <div style={{ display: 'flex', gap: 48, alignItems: 'start', justifyContent: 'center' }}>
      <div style={{ width: 300 }}><CodingCompanion sessionKey="rotation-fixture" /></div>
      <section id="rotation-lab" style={{ width: 280, padding: 16, border: '1px solid var(--hairline)', borderRadius: 16 }}>
        <h2 style={{ fontSize: 14 }}>旋转交互 · 合成工作阶段</h2>
        {mounted && <CompanionCharacter name="旋转搭档" phase={phase} reaction="none" motion={motion}
          accessory="glasses" growth={3} onPat={() => setPats(value => value + 1)} />}
      </section>
    </div>
    {desktop && <DesktopCompanion />}
    <section id="rotation-sheet" style={{ marginTop: 28, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
      {COMPANION_CHARACTERS.flatMap(character => [-32, 0, 32].map(yaw => <article key={character.id + yaw}
        style={{ ...companionProjection({ yaw, pitch: yaw ? 10 : 0 }), textAlign: 'center', padding: 16,
          background: 'var(--surface-2)', borderRadius: 16 } as CSSProperties}>
        <CodeGhostSprite phase={phase} motion={false} character={character.id} accessory="scarf" growth={3} />
        <p>{character.name} · {yaw}°</p>
      </article>))}
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
