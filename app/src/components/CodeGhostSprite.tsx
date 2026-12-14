import { memo, useId, useRef } from 'react';
import { useCompanionAnimation } from './useCompanionAnimation';
import type { CompanionLocomotion } from '../lib/companionAnimation';
import type { ActivityPhase } from '../api/agentActivity';
import type { CompanionInteraction } from '../data/companionRelationship';
import { companionAccessory, companionCharacter, type CompanionAccessory, type CompanionCharacterId } from '../data/companionAppearance';
import { CompanionWorkProps } from './CompanionWorkProps';

interface CodeGhostSpriteProps {
  phase: ActivityPhase;
  motion?: boolean;
  reaction?: CompanionInteraction | 'celebrate' | 'none';
  character?: CompanionCharacterId;
  accessory?: CompanionAccessory;
  growth?: number;
  locomotion?: CompanionLocomotion;
}

/** CodeGhost 原创角色；只接收展示状态，不读取任务仓库或用户数据。 */
export const CodeGhostSprite = memo(function CodeGhostSprite({
  phase,
  motion = true,
  reaction = 'none',
  character = 'codeghost-brand',
  accessory = 'none',
  growth = 0,
  locomotion = 'none',
}: CodeGhostSpriteProps) {
  const id = useId();
  const animationTarget = useRef<SVGSVGElement>(null);
  useCompanionAnimation(animationTarget, motion, phase, reaction, locomotion);
  const paint = (name: string) => `url(#${id}-${name})`;
  const identity = companionCharacter(character);
  const outfit = companionAccessory(accessory);
  const bodyPath = identity === 'moon' ? 'M72 100C56 76 63 48 81 36L73 16q28 4 30 23 17-6 35 0 3-22 29-25l-8 28c22 16 22 45 12 62l-3 24q25 27 6 40-13 10-31-8l-19-9-21 16q-30 23-35 0l8-30Z'
    : identity === 'sprout' ? 'M76 108C63 79 81 58 98 49q21-12 44 0c25 13 34 38 22 63l7 26q18 35-8 37l-23-12-21 17-19-18q-27 23-32 0l10-30Z'
      : 'M71 103C65 72 75 49 99 40c16-6 34-2 46-16 7 10 5 19-1 24 25 5 34 28 29 57l-4 28c1 16 12 29 5 40-8 12-22 4-32-7l-10-10c-6-6-14-5-20 2l-12 14c-10 11-23 12-30 3-8-11 4-28 3-44l-2-28Z';
  const palette = identity === 'moon' ? ['#fcf8ff', '#dacff1', '#8c79b0', '#4b3b73'] : identity === 'sprout' ? ['#ffffef', '#dfebc4', '#8eaa76', '#405c4a'] : ['#f3faff', '#c5d9eb', '#819cb9', '#3e5877'];
  return <svg ref={animationTarget} className="companion-art codeghost-sprite" data-locomotion={locomotion} data-animation-samples="144" data-character={identity} data-silhouette="spectral" data-accessory={outfit} data-growth={Math.max(0, Math.min(3, Math.trunc(growth) || 0))}
    data-depth="2.5d" data-volume="layered" data-phase={phase} data-reaction={reaction} data-motion={motion ? 'on' : 'off'}
    viewBox="0 0 240 216" fill="none" aria-hidden="true">
    <defs>
      <path id={`${id}-volume-shape`} d={bodyPath} />
      <clipPath id={`${id}-volume-clip`}><use href={`#${id}-volume-shape`} /></clipPath>
      <radialGradient id={`${id}-shell`} gradientUnits="userSpaceOnUse" cx="96" cy="64" r="102" gradientTransform="rotate(30 96 64) scale(.9 1.2)">
        <stop stopColor="#fff" /><stop offset=".28" stopColor={palette[0]} /><stop offset=".53" stopColor={palette[1]} /><stop offset=".75" stopColor={palette[2]} /><stop offset=".93" stopColor={palette[3]} /><stop offset="1" stopColor="#233b58" />
      </radialGradient>
      <linearGradient id={`${id}-depth`} x1="80" y1="55" x2="173" y2="154" gradientUnits="userSpaceOnUse">
        <stop stopColor="#6f93b1" /><stop offset=".45" stopColor="#24384f" /><stop offset=".8" stopColor="#192c42" /><stop offset="1" stopColor="#567d9c" />
      </linearGradient>
      <radialGradient id={`${id}-belly`} gradientUnits="userSpaceOnUse" cx="107" cy="124" r="53" gradientTransform="translate(0 23) scale(1 .8)">
        <stop stopColor="#edf9ff" stopOpacity=".96" /><stop offset=".5" stopColor="#bfd8eb" stopOpacity=".35" /><stop offset="1" stopColor="#3a5473" stopOpacity=".7" />
      </radialGradient>
      <linearGradient id={`${id}-rim`} x1="87" y1="62" x2="152" y2="116" gradientUnits="userSpaceOnUse">
        <stop stopColor="#f5fcff" /><stop offset=".22" stopColor="#b7cede" /><stop offset=".52" stopColor="#566e88" /><stop offset=".75" stopColor="#14283f" /><stop offset="1" stopColor="#a2cde4" />
      </linearGradient>
      <radialGradient id={`${id}-palm`} cx=".3" cy=".2" r=".82">
        <stop stopColor="#f8fcff" /><stop offset=".35" stopColor="#d0e4f2" /><stop offset=".7" stopColor="#839fba" /><stop offset="1" stopColor="#344d6b" />
      </radialGradient>
      <radialGradient id={`${id}-occlusion`}>
        <stop stopColor="#030d1c" stopOpacity=".65" /><stop offset="1" stopColor="#030d1c" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${id}-specular`}>
        <stop stopColor="#fff" stopOpacity=".7" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}-edge`} x1="73" y1="42" x2="164" y2="184" gradientUnits="userSpaceOnUse">
        <stop stopColor="#a9c4d9" /><stop offset=".5" stopColor="#d1eaff" /><stop offset="1" stopColor="#6caccc" />
      </linearGradient>
      <radialGradient id={`${id}-glass`} cx="108" cy="65" r="71" gradientUnits="userSpaceOnUse">
        <stop stopColor="#4b708c" /><stop offset=".3" stopColor="#243e58" /><stop offset=".7" stopColor="#091525" /><stop offset="1" stopColor="#020810" />
      </radialGradient>
      <linearGradient id={`${id}-reflection`} x1="99" y1="59" x2="125" y2="104" gradientUnits="userSpaceOnUse">
        <stop stopColor="#fff" stopOpacity=".32" /><stop offset="1" stopColor="#caeaff" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-hologram`} x1="157" y1="99" x2="193" y2="145" gradientUnits="userSpaceOnUse">
        <stop stopColor="#092c46" stopOpacity=".92" /><stop offset="1" stopColor="#13657a" stopOpacity=".78" />
      </linearGradient>
      <radialGradient id={`${id}-shadow`}>
        <stop stopColor="#55c5e9" stopOpacity=".24" /><stop offset="1" stopColor="#55c5e9" stopOpacity="0" />
      </radialGradient>
    </defs>
    <g className="ghost-shadow"><ellipse cx="125" cy="201" rx="54" ry="11" fill={paint('occlusion')} /><ellipse cx="120" cy="198" rx="42" ry="5" fill={paint('shadow')} /></g>
    <g className="ghost-perspective">
    <g className="ghost-body">
      <g className="ghost-signal" stroke="currentColor" strokeLinecap="round">
        <path d="M157 42c22 9 33 31 28 52" strokeWidth="1" opacity=".35" />
        <circle className="ghost-signal-node" cx="170" cy="50" r="3" fill="currentColor" stroke="none" />
        <circle className="ghost-signal-node" cx="183" cy="67" r="2.5" fill="currentColor" stroke="none" />
        <circle className="ghost-signal-node" cx="186" cy="87" r="2" fill="currentColor" stroke="none" />
      </g>
      <g className="ghost-shell">
        <g className="ghost-growth-mantle" fill={paint('depth')} stroke="currentColor" strokeWidth="1.1"><path d="M77 116q-28 4-26 40l27-14m86-26q28 4 26 40l-27-14" /><path className="ghost-growth-crown" d="m107 23 4-13 9 8 9-8 4 13-13 5Z" fill={paint('shell')} /></g>
        <g className="ghost-volume" fill={paint('depth')} stroke="#63839d" strokeWidth=".7">
          {[1, .875, .75, .625, .5, .375, .25, .125].map(depth => <use key={depth} href={`#${id}-volume-shape`}
            className="ghost-volume-slice" style={{ transform: `translate(120px, 108px) scale(${1 - depth * depth * .17}) translate(-120px, -108px)`,
              translate: `calc(var(--ghost-volume-x, 3.17px) * ${depth}) calc(var(--ghost-volume-y, 0px) * ${depth})` }} />)}
        </g>
        <path className="ghost-shell-depth" d={bodyPath} fill={paint('depth')} stroke="#577f9e" strokeWidth=".8" />
        <path className="ghost-silhouette" d={bodyPath} fill={paint('shell')} stroke={paint('edge')} strokeWidth="1.4" strokeLinejoin="round" />
        <g className="ghost-turn-light" clipPath={paint('volume-clip')}><ellipse cx="92" cy="78" rx="38" ry="74" fill={paint('specular')} opacity=".34" /></g>
        <path className="ghost-belly-volume" d="M78 112c17 9 60 11 85-3-6 24-3 38 6 57-10 11-21-11-33-16-10-5-21-2-30 10-12 15-30 24-30 4 7-19 6-38 2-52Z" fill={paint('belly')} />
        <ellipse cx="123" cy="117" rx="45" ry="13" fill={paint('occlusion')} />
        <path d="M80 67c9-19 25-22 45-24 8-1 14-3 19-8" stroke="white" strokeWidth="3" strokeLinecap="round" opacity=".8" />
        <path d="M151 52c16 11 20 28 16 53l-5 31c0 12 8 23 7 31" stroke="#5489aa" strokeWidth="2" opacity=".3" strokeLinecap="round" />
        <g className="ghost-foot ghost-foot-left"><path d="M80 148c-4 12-8 22-3 25 8 5 18-7 24-15-10 3-16-1-21-10Z" fill={paint('palm')} /><path d="M80 150c-4 12-6 19-2 20 5 2 12-4 17-9" stroke="#e5f6ff" strokeWidth="1.5" opacity=".65" strokeLinecap="round" /></g>
        <g className="ghost-foot ghost-foot-right"><path d="M145 151c6 7 12 11 19 8 6 14-1 17-8 12l-11-10v-10Z" fill={paint('palm')} /><path d="M147 155c7 10 12 14 17 11" stroke="#b4e7ff" strokeWidth="1.5" opacity=".6" strokeLinecap="round" /></g>
        <path d="M86 119c18 8 48 9 65-1" stroke="#718ca4" strokeWidth="1" opacity=".35" />
        {identity === 'moon' && <g className="ghost-moon-crown"><path d="m78 25 16 16-14 5Zm80-1-9 21 13 2Z" fill="#c0a5e6" /><path d="M133 42a10 10 0 1 1-14-12 8 8 0 0 0 14 12Z" fill="#ffe4a7" /><path d="m66 103-15 21 18 9" stroke="#c4b1ec" strokeWidth="4" strokeLinecap="round" /></g>}
        {identity === 'sprout' && <g className="ghost-leaf-crown"><path d="M120 52q-32 0-30-29 28-2 30 29Z" fill="#7dad74" stroke="#bbdbaa" /><path d="M120 52q-1-33 29-36 8 29-29 36Z" fill="#b5d78a" stroke="#d3e8b1" /><path d="m119 51-16-18m17 18 19-24" stroke="#527d53" strokeWidth="1.5" /><path d="m73 109-18 8 10 19 10-9m92-18 18 8-10 19-10-9" fill="#7dad74" stroke="#b5d78a" /></g>}
        <g className="ghost-face">
          <path className="ghost-visor-depth" d="M87 64c16-9 51-11 66-2 16 9 16 35 4 46-12 11-53 13-68 3-14-9-16-36-2-47Z" transform="translate(2 4)" fill="#11263e" stroke="#9cbdd4" strokeWidth="1.5" />
          <path d="M87 64c16-9 51-11 66-2 16 9 16 35 4 46-12 11-53 13-68 3-14-9-16-36-2-47Z" fill={paint('rim')} stroke="#f0faff" strokeOpacity=".5" strokeWidth=".8" />
          <path d="M89 65c15-8 47-10 62-2 14 8 15 33 3 43-12 10-49 12-63 3-13-9-14-33-2-44Z" fill={paint('glass')} stroke="#1b3349" strokeWidth="1.5" />
          <path d="M89 67c12-7 42-9 57-4-22 1-38 8-57 20-5-5-5-11 0-16Z" fill={paint('reflection')} />
          <ellipse className="ghost-specular" cx="103" cy="67" rx="19" ry="7" fill={paint('specular')} transform="rotate(-12 103 67)" />
          <path d="M158 76c4 13-2 25-11 29" stroke="#81cbe9" strokeOpacity=".38" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M89 105c14 11 46 10 61 2" stroke="#639aba" strokeWidth=".8" opacity=".55" />
          <g className="ghost-eyes" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
            <g className="ghost-expression ghost-expression-code"><path d="m106 79-7 7 7 6m31-13 7 7-7 6" strokeWidth="2.5" opacity=".35" /><path d="M108 83v7m26-7v7" strokeWidth="5" /><path className="ghost-code-slash" d="m123 84-3 9" strokeWidth="1.8" opacity=".5" /></g>
            <g className="ghost-expression ghost-expression-happy"><path d="m99 88 7-7 7 7m18 0 7-7 7 7" /></g>
            <g className="ghost-expression ghost-expression-rest"><path d="M99 88h12m22 0h12" strokeWidth="3" /></g>
            <g className="ghost-expression ghost-expression-alert"><path d="m99 84 10 4m24 0 10-4" /><path d="M120 95h3" strokeWidth="2.5" /></g>
          </g>
          <g className="ghost-face-scan"><path d="M87 76h71" stroke="currentColor" strokeWidth="1.5" opacity=".45" /></g>
          {outfit === 'glasses' && <g className="ghost-accessory-glasses" stroke="#ffe7b6" strokeWidth="2"><rect x="94" y="76" width="23" height="21" rx="7" /><rect x="127" y="76" width="23" height="21" rx="7" /><path d="M117 84h10m-38-4 5 3m56 0 7-3" /></g>}
        </g>
        <g className="ghost-core" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d="M111 136a10 10 0 0 1 17-7m3 6a10 10 0 0 1-17 9" strokeWidth="1" opacity=".55" />
          <path d="M120 131v7m0 0-5 4m5-4 5 4" strokeWidth="1.5" /><circle cx="120" cy="130" r="2" fill="currentColor" stroke="none" /><circle cx="114" cy="143" r="2" fill="currentColor" stroke="none" /><circle cx="126" cy="143" r="2" fill="currentColor" stroke="none" />
        </g>
      </g>
      {outfit === 'scarf' && <g className="ghost-accessory-scarf"><path d="M81 113q39 19 79-1l-2 13q-36 17-75-1Z" fill={identity === 'sprout' ? '#e8b369' : identity === 'moon' ? '#e9bc8e' : '#6fc8dd'} stroke="#f0e7d0" strokeOpacity=".45" /><path className="ghost-scarf-tail" d="m146 123 18 3 5 30-17-6Z" fill={identity === 'sprout' ? '#c58d51' : '#599bb1'} /><path d="m155 146 12 3" stroke="#fff" strokeOpacity=".5" /></g>}
      <g className="ghost-growth-badge" fill="currentColor"><path d="m119 119 2 4 5 1-4 3 1 5-4-2-4 2 1-5-4-3 5-1Z" /><circle className="ghost-growth-dot" cx="108" cy="126" r="2" /><circle className="ghost-growth-dot" cx="130" cy="126" r="2" /></g>
      <CompanionWorkProps />
      <g className="ghost-terminal">
        <path d="m148 115 37-8 8 33-37 8-8-33Z" fill={paint('hologram')} stroke="currentColor" strokeWidth="1" />
        <path d="m152 121 35-8" stroke="currentColor" strokeWidth=".7" opacity=".45" />
        <path className="ghost-code-line" d="m158 127 5 3-3 5m7-1 9-2m-9 7 15-3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="153" cy="117" r="1" fill="currentColor" /><circle cx="157" cy="116" r="1" fill="currentColor" opacity=".5" />
      </g>
      <g className="ghost-keyboard">
        <path d="m85 143 63 3 12 13-82-4 7-12Z" fill="#123c52" fillOpacity=".85" stroke="currentColor" strokeWidth="1" />
        <path d="m84 155 72 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path className="ghost-keys" d="m91 147 48 3m-52 1 59 3m-48-7-2 6m12-6-1 7m12-6v6m10-5 1 6m10-5 2 6" stroke="currentColor" strokeWidth="1" opacity=".7" />
      </g>
      <g className="ghost-document">
        <path d="m153 120 27-4 6 36-27 4-6-36Z" fill={paint('hologram')} stroke="currentColor" strokeWidth="1" />
        <path d="m160 127 14-2m-13 8 16-2m-15 8 11-2m-10 8 14-2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" opacity=".8" />
      </g>
      <g className="ghost-hand ghost-hand-left"><path d="M64 113c-8-2-15 14-11 21 4 8 18-1 21-10 2-6-4-10-10-11Z" fill={paint('palm')} stroke={paint('edge')} strokeWidth="1.2" /><path d="m57 128 7-8" stroke="white" strokeWidth="2" opacity=".8" strokeLinecap="round" /></g>
      <g className="ghost-hand ghost-hand-right"><path d="M179 113c8-2 15 14 11 21-4 8-18-1-21-10-2-6 4-10 10-11Z" fill={paint('palm')} stroke={paint('edge')} strokeWidth="1.2" /><path d="m185 128-6-8" stroke="#d9f3ff" strokeWidth="2" opacity=".8" strokeLinecap="round" /></g>
      <g className="ghost-result" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path className="ghost-check" d="m192 87 5 5 9-11" />
        <path className="ghost-alert" d="M183 94v10m0 6v1" />
        <g className="ghost-pause"><path d="M184 92v11m7-11v11" /></g>
      </g>
      <g className="ghost-emote" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <g className="ghost-emote-aura" opacity=".7">
          <ellipse cx="120" cy="112" rx="71" ry="78" strokeWidth="1" />
          <ellipse cx="120" cy="112" rx="80" ry="87" strokeWidth="1" opacity=".4" />
        </g>
        <g className="ghost-emote-heart" fill="currentColor" stroke="none">
          <path d="M72 66c-8-7-18 4-8 13l8 7 8-7c10-9 0-20-8-13Z" />
          <path d="M184 74c-6-5-13 3-6 9l6 5 6-5c7-6 0-14-6-9Z" opacity=".7" />
        </g>
        <g className="ghost-emote-star">
          <path d="m201 88 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7Z" fill="currentColor" stroke="none" />
          <path d="M213 78v8m-4-4h8" strokeWidth="2" />
        </g>
      </g>
    </g>
    </g>
  </svg>;
});
