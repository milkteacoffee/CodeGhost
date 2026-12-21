import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CompanionChat } from './CompanionChat';
import { CodeGhostSprite } from './CodeGhostSprite';
import type { ActivityPhase } from '../api/agentActivity';
import { personalizationIdentity, type Personalization } from '../api/personalization';
import { COMPANION_DRAFT_EVENT, companionDraftHint, type CompanionDraftSignal } from '../api/companionAwareness';
import type { CompanionAppearance } from '../data/companionAppearance';
import { COMPANION_STATES } from '../data/companion';
import './companion-personalization.css';

/** 仅在提示出现时测量，随输入区增高、缩放和窗口变化让位。 */
function useCompanionPlacement(visible: boolean) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = popup.current;
    const composer = document.querySelector('.chat .cg-composer-surface');
    if (!visible || !element || !composer) return;
    const place = () => {
      const dock = element.parentElement!;
      const anchor = dock.getBoundingClientRect();
      const input = composer.getBoundingClientRect();
      const scale = anchor.height / dock.offsetHeight;
      if (!scale) return;
      const overlaps = anchor.right - element.offsetWidth * scale < input.right && anchor.right > input.left;
      const bottom = Math.min(anchor.top, overlaps ? input.top : anchor.top) - 8 * scale;
      element.style.bottom = `${(anchor.bottom - bottom) / scale}px`;
      element.style.visibility = bottom < (element.offsetHeight + 8) * scale ? 'hidden' : '';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(composer);
    observer.observe(element);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [visible]);
  return popup;
}

/** 默认只占一个小图标；输入气泡不调用模型，点击才打开独立陪伴对话。 */
export function CompanionDock({ settings, sessionKey, phase, appearance, growth, motion, onSettings }: {
  settings: Personalization; sessionKey: string; phase: ActivityPhase; appearance: CompanionAppearance;
  growth: number; motion: boolean; onSettings: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [hint, setHint] = useState('');
  const lastHint = useRef(Number.NEGATIVE_INFINITY);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const previousPhase = useRef(phase);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const show = (text: string) => {
      if (!text || chatOpen) { return; }
      lastHint.current = Date.now(); setHint(text); clearTimeout(expiry.current);
      expiry.current = setTimeout(() => setHint(''), 6000);
    };
    const listen = (event: Event) => {
      const signal = (event as CustomEvent<CompanionDraftSignal>).detail;
      if (signal?.sessionKey === sessionKey) { show(companionDraftHint(signal, settings.frequency, Date.now(), lastHint.current)); }
      else { setHint(''); }
    };
    window.addEventListener(COMPANION_DRAFT_EVENT, listen);
    return () => { window.removeEventListener(COMPANION_DRAFT_EVENT, listen); clearTimeout(expiry.current); };
  }, [sessionKey, settings.frequency, chatOpen]);
  useEffect(() => {
    if (previousPhase.current !== phase && settings.frequency !== 'quiet' && !chatOpen) {
      const line = phase === 'done' ? '🎉 这一轮已结束，验证结果见主对话。'
        : phase === 'error' ? '😵 这一轮没有完成，原因在主对话里。'
          : phase === 'attention' ? '有一项结果需要留意，可以回主对话查看。' : '';
      if (line) { queueMicrotask(() => setHint(line)); clearTimeout(expiry.current); expiry.current = setTimeout(() => setHint(''), 6000); }
    }
    previousPhase.current = phase;
  }, [phase, settings.frequency, chatOpen]);
  const close = () => { setChatOpen(false); trigger.current?.focus(); };
  const expanded = (hovered || focused) && !chatOpen;
  const showHint = !expanded && !chatOpen && settings.frequency !== 'quiet' && Boolean(hint);
  const hintRef = useCompanionPlacement(showHint);
  const cardRef = useCompanionPlacement(expanded);
  return <div className="companion-dock" data-phase={phase} aria-label="编码精灵"
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); } }}
    onKeyDown={event => { if (event.key === 'Escape') { setHovered(false); setFocused(false); setHint(''); } }}>
    {showHint && <div ref={hintRef} className="companion-dock-hint" role="status"><span>{hint}</span>
      <button type="button" aria-label="关闭精灵提醒" onClick={() => setHint('')}>×</button></div>}
    {expanded && <div ref={cardRef} className="companion-dock-card">
      <CodeGhostSprite phase={phase} character={appearance.character} accessory={appearance.accessory} growth={growth} motion={motion && settings.animation} />
      <strong>{settings.name} · {COMPANION_STATES[phase].label}</strong>
      <p>{hint || (settings.address ? `${settings.address}，需要时叫我。` : '需要时叫我，也可以一起聊几句。')}</p>
    </div>}
    <button ref={trigger} className="companion-dock-trigger" type="button" aria-label={`和${settings.name}聊天`} aria-expanded={chatOpen}
      onClick={() => { setHint(''); setChatOpen(value => !value); }}>
      <CodeGhostSprite phase={phase} character={appearance.character} accessory={appearance.accessory} growth={growth} motion={motion && settings.animation && expanded} />
    </button>
    {chatOpen && <CompanionChat key={sessionKey + personalizationIdentity(settings)} settings={settings} onClose={close} onSettings={onSettings} />}
  </div>;
}
