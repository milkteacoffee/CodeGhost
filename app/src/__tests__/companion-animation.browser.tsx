import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CompanionCharacter } from '../components/CompanionCharacter';
import { CodingCompanion } from '../components/CodingCompanion';
import DesktopCompanion from '../components/DesktopCompanion';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { COMPANION_CHARACTERS } from '../data/companionAppearance';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';
import type { ActivityPhase } from '../api/agentActivity';
import type { CompanionLocomotion, CompanionReaction } from '../lib/companionAnimation';
import { agentActivities } from '../api/agentActivity';
import '../design.css';
import '../components/codeghost-sprite.css';
import '../components/coding-companion.css';

let fixtureRun: ReturnType<typeof agentActivities.begin> | undefined;
Object.assign(window, { companionGaitFixture: {
  begin: () => { fixtureRun = agentActivities.begin('animation-fixture', 'D:/Fixture'); fixtureRun.publish({ phase: 'coding', detail: '合成任务，无模型请求' }); },
  finish: () => fixtureRun?.finish('stopped', '合成任务结束'),
} });

export function Fixture() {
  const [phase, setPhase] = useState<ActivityPhase>('idle');
  const [reaction, setReaction] = useState<CompanionReaction>('none');
  const [locomotion, setLocomotion] = useState<CompanionLocomotion>('none');
  const [motion, setMotion] = useState(true);
  const [mounted, setMounted] = useState(true);
  const [desktop, setDesktop] = useState(false);
  const [pats, setPats] = useState(0);
  return <main id="app" data-theme="dark" style={{ display: 'block', height: 'auto', minHeight: '100vh', overflow: 'visible', padding: 24, background: 'var(--surface-1)', color: 'var(--ink)' }}>
    <header style={{ display: 'flex', gap: 12, paddingBottom: 20 }}>
      <select aria-label="实验阶段" value={phase} onChange={event => setPhase(event.target.value as ActivityPhase)}>{COMPANION_PREVIEW_PHASES.map(item => <option key={item}>{item}</option>)}</select>
      <select aria-label="实验互动" value={reaction} onChange={event => setReaction(event.target.value as CompanionReaction)}>{['none', 'celebrate', 'pat', 'hello', 'cheer', 'comfort', 'highFive'].map(item => <option key={item}>{item}</option>)}</select>
      <select aria-label="实验移动" value={locomotion} onChange={event => setLocomotion(event.target.value as CompanionLocomotion)}>{['none', 'walk', 'run', 'run-in-place', 'jump', 'stretch'].map(item => <option key={item}>{item}</option>)}</select>
      <button onClick={() => setMotion(value => !value)}>切换动画</button><button onClick={() => setMounted(value => !value)}>切换挂载</button>
      <button onClick={() => setDesktop(value => !value)}>切换桌面</button><output id="pats">{pats}</output>
    </header>
    <div style={{ display: 'flex', gap: 40, justifyContent: 'center', alignItems: 'start' }}>
      <section id="animation-lab" style={{ width: 300, border: '1px solid var(--hairline)', padding: 12 }}>
        <h2>自主活动 · 合成任务状态</h2>
        {mounted && <CompanionCharacter name="活力搭档" phase={phase} reaction={reaction} motion={motion} onPat={() => setPats(value => value + 1)} accessory="scarf" growth={3} />}
      </section>
      <section id="sprite-lab" style={{ width: 240 }}><CodeGhostSprite phase={phase} reaction={reaction} locomotion={locomotion} motion={motion} accessory="glasses" /></section>
      <section style={{ width: 300 }}><CodingCompanion sessionKey="animation-fixture" /></section>
    </div>
    {desktop && <DesktopCompanion />}
    <section id="animation-sheet" style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 16, marginTop: 32 }}>
      {COMPANION_CHARACTERS.flatMap(character => Array.from({ length: 6 }, (_, index) => <article key={character.id + index} style={{ background: 'var(--surface-2)', padding: '30px 12px 12px', borderRadius: 14, textAlign: 'center' }}>
        <CodeGhostSprite phase={phase} reaction={reaction} locomotion={locomotion} motion={motion} character={character.id} accessory="scarf" growth={3} />
        <p>{character.name} · {index + 1}/6</p>
      </article>))}
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
