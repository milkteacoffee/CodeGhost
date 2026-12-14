import { memo, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useCompanionExploration } from './useCompanionExploration';
import { useCompanionRoaming } from './useCompanionRoaming';
import type { CompanionLocomotion } from '../lib/companionAnimation';
import type { ActivityPhase } from '../api/agentActivity';
import type { CompanionInteraction } from '../data/companionRelationship';
import type { CompanionAccessory, CompanionCharacterId } from '../data/companionAppearance';
import { CodeGhostSprite } from './CodeGhostSprite';
import { Tooltip } from './Tooltip';
import { useCompanionRotation } from './useCompanionRotation';

interface CompanionCharacterProps {
  name: string;
  phase: ActivityPhase;
  reaction: CompanionInteraction | 'celebrate' | 'none';
  motion: boolean;
  onPat: () => void;
  character?: CompanionCharacterId;
  accessory?: CompanionAccessory;
  growth?: number;
  roaming?: boolean;
  movement?: CompanionLocomotion;
  exploring?: boolean;
  onExplorationStop?: () => void;
}

export const CompanionCharacter = memo(function CompanionCharacter({
  name, phase, reaction, motion, onPat, character, accessory, growth, roaming = true, movement = 'none', exploring = false, onExplorationStop,
}: CompanionCharacterProps) {
  const rotation = useCompanionRotation(motion);
  const [nearby, setNearby] = useState(false);
  const [focused, setFocused] = useState(false);
  const exploration = useCompanionExploration(exploring && movement === 'none' && motion && reaction === 'none' && (phase === 'idle' || phase === 'done'), onExplorationStop);
  useEffect(() => { rotation.resetLook(); }, [exploration.active, rotation.resetLook]);
  const roam = useCompanionRoaming(motion && roaming && movement === 'none' && !exploring && !nearby && !focused && reaction === 'none' && (phase === 'idle' || phase === 'done'));
  const hint = useId();
  const figure = <Tooltip label={`摸摸${name}的头`}
    description="按住精灵拖动可转动视角，方向键微调，Home回正；单击仍摸头，不改变任务。" placement="left">
    <button ref={rotation.button} className="companion-character" type="button" aria-label={`摸摸${name}的头`}
      aria-describedby={hint} {...rotation.handlers} onClick={event => { if (rotation.allowPat(event.detail === 0)) { onPat(); } }}>
      <CodeGhostSprite phase={phase} reaction={reaction} motion={motion} character={character} accessory={accessory} growth={growth} locomotion={movement !== 'none' ? movement : exploration.active ? exploration.locomotion : roam.locomotion} />
    </button>
  </Tooltip>;
  return <div ref={roam.stage} className="companion-turntable" onPointerEnter={() => setNearby(true)} onPointerLeave={() => setNearby(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setFocused(false); } }}>
    <span id={hint} className="companion-rotation-hint">按住拖动旋转，方向键微调，Home回正；单击或空格摸头。</span>
    <div ref={exploration.home} className="companion-exploration-home" data-exploring={exploration.active}>
    <div ref={roam.mover} className="companion-wanderer">
      {!exploration.active && figure}
    </div>
    </div>
    {exploration.active && createPortal(<div ref={exploration.explorer} className="companion-explorer" data-locomotion={exploration.locomotion} aria-label="正在窗口探索的编码精灵">{figure}</div>, document.getElementById('app') ?? document.body)}
    <div className="companion-rotation-controls" role="group" aria-label="精灵旋转视角">
      <button type="button" aria-label="精灵向左旋转" title="向左旋转6°" onClick={() => rotation.rotate(-6)}>↶</button>
      <button type="button" aria-label="精灵视角回正" title="恢复默认视角" onClick={rotation.reset}>回正</button>
      <button type="button" aria-label="精灵向右旋转" title="向右旋转6°" onClick={() => rotation.rotate(6)}>↷</button>
    </div>
  </div>;
});
