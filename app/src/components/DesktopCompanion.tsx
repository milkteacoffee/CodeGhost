import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { CodeGhostSprite } from './CodeGhostSprite';
import type { CompanionLocomotion } from '../lib/companionAnimation';
import { companionMovementDuration, COMPANION_MOVEMENT_PREVIEWS, type CompanionMovement } from '../lib/companionMovement';
import { Tooltip } from './Tooltip';
import { useCompanionRotation } from './useCompanionRotation';
import { COMPANION_STATES } from '../data/companion';
import type { ActivityPhase } from '../api/agentActivity';
import { companionAccessory, companionCharacter, type CompanionAccessory, type CompanionCharacterId } from '../data/companionAppearance';
import type { CompanionInteraction } from '../data/companionRelationship';
import { normalizeCalendarNotice, type CalendarNotice } from '../api/workbenchCalendar';
import './codeghost-sprite.css';
import './desktop-companion.css';

export interface DesktopPetState {
  name: string;
  phase: ActivityPhase;
  motion: boolean;
  theme: string;
  character?: CompanionCharacterId;
  accessory?: CompanionAccessory;
  growth?: number;
  reaction?: CompanionInteraction | 'celebrate' | 'none';
  calendar?: CalendarNotice;
}
export function normalizeDesktopPetState(next: DesktopPetState): DesktopPetState {
  const calendar = normalizeCalendarNotice(next.calendar);
  return { name: next.name.slice(0, 24), phase: next.phase, motion: next.motion === true, theme: next.theme === 'light' ? 'light' : 'dark',
    character: companionCharacter(next.character), accessory: companionAccessory(next.accessory),
    growth: typeof next.growth === 'number' && Number.isFinite(next.growth) ? Math.max(0, Math.min(3, Math.trunc(next.growth))) : 0,
    reaction: ['hello', 'pat', 'cheer', 'highFive', 'comfort', 'celebrate'].includes(next.reaction ?? '') ? next.reaction : 'none',
    ...(calendar ? { calendar } : {}) };
}
export const desktopPetAction = (action: 'open' | 'drag' | 'return' | 'close' | 'roam-start' | 'roam-stop') => invoke<void>('desktop_companion_action', { action });

// 只传显示数据，不传路径、会话文本、凭据、工具参数或审批能力。
export function useDesktopPetBridge(state: DesktopPetState, enabled = true) {
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    if (!isTauri() || !enabled) return;
    let disposed = false;
    const send = () => { if (!disposed) void emitTo('companion', 'companion:state', latest.current).catch(() => {}); };
    const ready = listen('companion:ready', send);
    const interval = window.setInterval(send, 3000);
    send();
    return () => { disposed = true; clearInterval(interval); void ready.then(stop => stop()).catch(() => {}); };
  }, [enabled]);
  useEffect(() => {
    if (enabled && isTauri()) void emitTo('companion', 'companion:state', state).catch(() => {});
  }, [enabled, state.name, state.phase, state.motion, state.theme, state.character, state.accessory, state.growth,
    state.reaction, state.calendar?.id]);
}

export default function DesktopCompanion() {
  const [state, setState] = useState<DesktopPetState>({ name: '小幽', phase: 'idle', motion: true, theme: 'dark' });
  const [menu, setMenu] = useState(false);
  const [reply, setReply] = useState('');
  const [connected, setConnected] = useState(false);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [visible, setVisible] = useState(!document.hidden);
  const [roaming, setRoaming] = useState(false);
  const [locomotion, setLocomotion] = useState<CompanionLocomotion>('walk');
  const [exercise, setExercise] = useState<Exclude<CompanionMovement, 'walk' | 'run'> | 'none'>('none');
  const [nearby, setNearby] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!isTauri()) { return; }
    let disposed = false;
    const subscription = listen('companion:roam-stopped', () => { if (!disposed) { setRoaming(false); } }).catch(() => () => {});
    const movement = listen<string>('companion:locomotion', event => {
      if (!disposed && ['walk', 'run', 'climb', 'cling', 'perch'].includes(event.payload)) { setLocomotion(event.payload as CompanionLocomotion); }
    }).catch(() => () => {});
    return () => { disposed = true; void subscription.then(stop => stop()).catch(() => {}); void movement.then(stop => stop()).catch(() => {}); };
  }, []);
  const canExercise = connected && visible && state.motion && !reduced && state.reaction === 'none' && (state.phase === 'idle' || state.phase === 'done');
  useEffect(() => {
    if (exercise === 'none') { return; }
    if (!canExercise) { setExercise('none'); return; }
    const timer = window.setTimeout(() => setExercise('none'), companionMovementDuration(exercise) * (exercise === 'run-in-place' ? 3 : 1));
    return () => clearTimeout(timer);
  }, [exercise, canExercise]);
  const calendar = connected && visible && (state.phase === 'idle' || state.phase === 'done') ? state.calendar : undefined;
  const strolling = roaming && canExercise && exercise === 'none' && !menu && !nearby && !focused && !reply && !calendar;
  useEffect(() => {
    let disposed = false;
    if (strolling) { void desktopPetAction('roam-start').catch(() => { if (!disposed) { setRoaming(false); setReply('自由活动暂不可用，可继续手动拖动。'); } }); }
    else { void desktopPetAction('roam-stop').catch(() => {}); }
    return () => { disposed = true; void desktopPetAction('roam-stop').catch(() => {}); };
  }, [strolling]);
  const rotation = useCompanionRotation(visible && state.motion && !reduced);
  const lastUpdate = useRef(0);
  const pointer = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const replyTimer = useRef<number | undefined>(undefined);
  const action = (type: 'drag' | 'return' | 'close') => {
    void desktopPetAction(type).catch(() => setReply('操作未完成，请返回主窗口重试。'));
  };
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    const visibility = () => setVisible(!document.hidden);
    query.addEventListener('change', update);
    document.addEventListener('visibilitychange', visibility);
    let disposed = false;
    const subscription = isTauri() ? listen<DesktopPetState>('companion:state', event => {
      const next = event.payload;
      if (disposed || !next || typeof next.name !== 'string' || !Object.hasOwn(COMPANION_STATES, next.phase)) return;
      setState(normalizeDesktopPetState(next));
      setConnected(true);
      lastUpdate.current = Date.now();
    }).then(async stop => {
      if (disposed) { stop(); return () => {}; }
      await emitTo('main', 'companion:ready', null);
      return stop;
    }) : Promise.resolve(() => {});
    const timer = window.setInterval(() => { if (Date.now() - lastUpdate.current > 10000) setConnected(false); }, 3000);
    return () => { disposed = true; clearInterval(timer); clearTimeout(replyTimer.current); query.removeEventListener('change', update); document.removeEventListener('visibilitychange', visibility); void subscription.then(stop => stop()).catch(() => {}); };
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = state.theme; }, [state.theme]);
  const phase = connected ? state.phase : 'idle';
  return <main className="desktop-pet" aria-label="桌面编码精灵" onPointerEnter={() => setNearby(true)} onPointerLeave={() => setNearby(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setFocused(false); } }}
    onContextMenu={event => { event.preventDefault(); setMenu(value => !value); }} onKeyDown={event => { if (event.key === 'Escape') { setMenu(false); setReply(''); setRoaming(false); setExercise('none'); } }}>
    {(reply || menu || calendar) && <div className="desktop-pet-bubble" role="status">{reply || (menu
      ? `${state.name} · ${connected ? COMPANION_STATES[phase].label : '等待主窗口同步'}` : calendar?.speech)}
      {!reply && !menu && calendar?.kind === 'annual' && <button type="button" onClick={() => action('return')}>回到工作台查看回顾</button>}
    </div>}
    <Tooltip label="拖动桌面精灵，点击摸头，右键打开菜单" description="拖动到桌面任意位置；互动不操作文件或调用模型。" placement="top" delay={900}>
    <button ref={rotation.button} type="button" className="desktop-pet-body" aria-label="拖动桌面精灵，点击摸头，右键打开菜单" title="拖动移动 · 方向键旋转 · Home回正 · 右键菜单"
      onKeyDown={rotation.onKeyDown} onPointerLeave={rotation.resetLook} onBlur={rotation.resetLook}
      onPointerDown={event => { if (event.button === 0) pointer.current = { x: event.clientX, y: event.clientY, moved: false }; }}
      onPointerMove={event => { rotation.followPointer(event); const p = pointer.current; if (p && !p.moved && Math.hypot(event.clientX - p.x, event.clientY - p.y) > 4) { p.moved = true; action('drag'); } }}
      onPointerCancel={() => { pointer.current = null; }}
      onClick={() => { if (pointer.current?.moved) { pointer.current = null; return; } pointer.current = null; setReply(`${state.name}收到摸摸头啦。`); clearTimeout(replyTimer.current); replyTimer.current = window.setTimeout(() => setReply(''), 2800); }}>
      <CodeGhostSprite phase={phase} reaction={reply.includes('摸摸头') ? 'pat' : connected ? state.reaction : 'none'} motion={visible && state.motion && !reduced} locomotion={exercise !== 'none' ? exercise : calendar?.kind === 'programmer-day' && !reply && !menu ? 'stretch' : strolling ? locomotion : 'none'}
        character={state.character} accessory={state.accessory} growth={state.growth} />
    </button></Tooltip>
    <Tooltip label="桌面精灵菜单" description="打开返回工作台和关闭精灵操作。" placement="top"><button className="desktop-pet-menu-toggle" type="button" aria-label="桌面精灵菜单" title="打开精灵菜单" aria-expanded={menu} onClick={() => setMenu(value => !value)}>···</button></Tooltip>
    {menu && <div className="desktop-pet-menu" aria-label="桌面精灵操作">
      <button type="button" aria-label="桌面精灵自由活动" aria-pressed={roaming} onClick={() => { setRoaming(value => !value); setFocused(false); setMenu(false); }}>{roaming ? '停止自由活动' : '开启自由活动'}</button>
      <div className="desktop-pet-rotation" role="group" aria-label="桌面精灵旋转视角">
        <button type="button" aria-label="桌面精灵向左旋转" onClick={() => rotation.rotate(-6)}>↶</button>
        <button type="button" aria-label="桌面精灵视角回正" onClick={rotation.reset}>回正</button>
        <button type="button" aria-label="桌面精灵向右旋转" onClick={() => rotation.rotate(6)}>↷</button>
      </div>
      <div className="desktop-pet-exercises" role="group" aria-label="桌面精灵原地动作">
        {COMPANION_MOVEMENT_PREVIEWS.filter(item => item.id !== 'walk' && item.id !== 'run').map(item =>
          <button key={item.id} type="button" disabled={!canExercise} onClick={() => {
            setReply(''); setExercise(item.id as Exclude<CompanionMovement, 'walk' | 'run'>); setMenu(false);
          }}>{item.label}</button>)}
      </div>
      <Tooltip label="回到工作台" description="关闭精灵窗口并恢复主工作台。" placement="top"><button type="button" onClick={() => action('return')}>回到工作台</button></Tooltip>
      <Tooltip label="关闭精灵" description="只关闭桌面精灵，不中断工作台任务。" placement="top"><button type="button" onClick={() => action('close')}>关闭精灵</button></Tooltip>
    </div>}
  </main>;
}
