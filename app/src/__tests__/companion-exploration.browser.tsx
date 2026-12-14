import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CompanionCharacter } from '../components/CompanionCharacter';
import { CodingCompanion } from '../components/CodingCompanion';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { COMPANION_CHARACTERS } from '../data/companionAppearance';
import type { ActivityPhase } from '../api/agentActivity';
import type { CompanionLocomotion } from '../lib/companionAnimation';
import '../design.css';
import '../components/codeghost-sprite.css';
import '../components/coding-companion.css';

export function Fixture() {
  const [enabled, setEnabled] = useState(true);
  const [phase, setPhase] = useState<ActivityPhase>('idle');
  const [platform, setPlatform] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [wide, setWide] = useState(false);
  const [motion, setMotion] = useState(true);
  const [pats, setPats] = useState(0);
  const [pose, setPose] = useState<CompanionLocomotion>('climb');
  return <main id="app" data-theme="dark" style={{ minHeight: '100vh' }}>
    <div style={{ padding: 20, display: 'flex', gap: 14 }}>
      <label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />窗口探索</label>
      <label><input type="checkbox" checked={motion} onChange={event => setMotion(event.target.checked)} />动画</label>
      <label><input type="checkbox" checked={mounted} onChange={event => setMounted(event.target.checked)} />挂载</label>
      <label><input type="checkbox" checked={platform} onChange={event => setPlatform(event.target.checked)} />真实平台</label>
      <label><input type="checkbox" checked={wide} onChange={event => setWide(event.target.checked)} />改变布局</label>
      <select aria-label="任务阶段" value={phase} onChange={event => setPhase(event.target.value as ActivityPhase)}><option value="idle">空闲</option><option value="coding">工作</option></select>
      <select aria-label="姿态" value={pose} onChange={event => setPose(event.target.value as CompanionLocomotion)}>{['climb', 'cling', 'perch'].map(value => <option key={value}>{value}</option>)}</select>
      <output aria-label="摸头次数">{pats}</output>
    </div>
    <section id="pose-sheet" style={{ display: 'flex', gap: 30, padding: 30 }}>
      {COMPANION_CHARACTERS.map(character => <article key={character.id}><CodeGhostSprite phase="idle" locomotion={pose} character={character.id} accessory="scarf" motion={motion} /><p>{character.name}</p></article>)}
    </section>
    <section className="composer" style={{ position: 'fixed', left: wide ? 120 : 300, right: 340, bottom: 20 }}>
      <div className="composer-box" style={{ height: 170, border: '1px solid #527381', borderRadius: 22, padding: 20, background: '#20242b' }}>
        <textarea aria-label="任务输入" placeholder="输入任务，不会被精灵读取" style={{ width: '100%', background: 'transparent' }} />
        <button type="button" aria-label="发送任务">发送任务</button>
      </div>
    </section>
    <div id="dock" style={{ position: 'fixed', width: 300, bottom: 18, right: 10 }}>
      {mounted && (platform ? <CodingCompanion sessionKey="exploration-fixture" /> : <CompanionCharacter name="攀爬搭档" phase={phase} reaction="none" motion={motion} exploring={enabled} onExplorationStop={() => setEnabled(false)} onPat={() => setPats(value => value + 1)} accessory="scarf" />)}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
