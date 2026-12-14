import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { CodeGhostSprite } from './CodeGhostSprite';
import { CompanionCharacter } from './CompanionCharacter';
import { desktopPetAction } from './DesktopCompanion';
import { COMPANION_CHARACTERS, COMPANION_ACCESSORIES, readCompanionAppearance, saveCompanionAppearance,
  companionGrowth, type CompanionAppearance } from '../data/companionAppearance';
import { readCompanionMemory } from '../data/companionRelationship';
import { COMPANION_MOVEMENT_PREVIEWS, type CompanionMovement } from '../lib/companionMovement';
import { openPersonalWorkbench } from '../api/workbenchState';
import { BoundedSelect } from './BoundedSelect';
import { usePersonalization } from './usePersonalization';
import './coding-companion.css';
import './codeghost-sprite.css';

/** 保留已有精灵和装扮，修改时合并最新成长记录，不挂载第二个任务观察器。 */
export default function CompanionAppearanceSettings() {
  const settings = usePersonalization();
  const [appearance, setAppearance] = useState(() => readCompanionAppearance(localStorage));
  const [movement, setMovement] = useState<CompanionMovement>('stretch');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const growth = companionGrowth(appearance, readCompanionMemory(localStorage).completedRuns);
  const change = (patch: Partial<Pick<CompanionAppearance, 'character' | 'accessory'>>) => {
    const next = { ...readCompanionAppearance(localStorage), ...patch };
    if (!saveCompanionAppearance(localStorage, next)) { setError('精灵外观保存失败，原记录已保留，请重试'); return; }
    setAppearance(next); setError(''); window.dispatchEvent(new Event('codeghost:companion-appearance'));
  };
  return <div aria-label="精灵外观与动作" className="companion-appearance-settings">
    <p>{growth.name} · 一起工作 {growth.minutes} 分钟</p>
    <h3>选择形象</h3><div className="companion-roster" role="group" aria-label="选择编码精灵">{COMPANION_CHARACTERS.map(item => <button key={item.id}
      type="button" aria-pressed={appearance.character === item.id} onClick={() => change({ character: item.id })}>
      <CodeGhostSprite phase="idle" character={item.id} motion={false} /><strong>{item.name}</strong></button>)}</div>
    <h3>选择装扮</h3><div className="companion-outfits" role="group" aria-label="选择精灵装扮">{COMPANION_ACCESSORIES.map(item => <button key={item.id}
      type="button" aria-pressed={appearance.accessory === item.id} onClick={() => change({ accessory: item.id })}>
      <CodeGhostSprite phase="idle" character={appearance.character} accessory={item.id} motion={false} /><strong>{item.name}</strong></button>)}</div>
    <details className="companion-preview-details" onToggle={event => { if (!event.currentTarget.open) { setPreview(false); } }}><summary>动作预览</summary><div className="companion-appearance-preview"><CompanionCharacter name={settings.name} phase="idle" reaction="none" movement={preview ? movement : 'none'}
      character={appearance.character} accessory={appearance.accessory} growth={growth.stage} motion={settings.animation && preview}
      roaming={false} exploring={false} onPat={() => setPreview(value => !value)} />
      <BoundedSelect aria-label="选择精灵预览动作" value={movement} onChange={event => setMovement(event.target.value as CompanionMovement)}>
        {COMPANION_MOVEMENT_PREVIEWS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </BoundedSelect><button type="button" onClick={() => setPreview(value => !value)}>{preview ? '停止预览' : '预览动作'}</button>
    </div></details>
    <div className="compact-actions">
      {isTauri() && <button type="button" disabled={!settings.enabled} onClick={() => {
        void desktopPetAction('open').catch(() => setError('桌面精灵未能打开，请重试'));
      }}>放到桌面</button>}
      <button type="button" onClick={() => openPersonalWorkbench()}>年度回顾与节日</button>
    </div>{error && <p role="alert">{error}</p>}
  </div>;
}
