import { useEffect, useRef, useState } from 'react';
import { companionExplorationRoute, explorationTravelDuration, type ExplorationPoint } from '../lib/companionExploration';
import type { CompanionLocomotion } from '../lib/companionAnimation';

export function useCompanionExploration(enabled: boolean, onStop?: () => void) {
  const home = useRef<HTMLDivElement>(null);
  const explorer = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [locomotion, setLocomotion] = useState<CompanionLocomotion>('none');
  const stopCallback = useRef(onStop);
  stopCallback.current = onStop;
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const refresh = () => setActive(enabled && !reduced.matches && !document.hidden && innerWidth >= 600 && innerHeight >= 420 && typeof Element.prototype.animate === 'function');
    refresh();
    reduced.addEventListener('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('resize', refresh);
    return () => { reduced.removeEventListener('change', refresh); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('resize', refresh); };
  }, [enabled]);
  useEffect(() => {
    const element = explorer.current, anchor = home.current;
    if (!enabled || !active || !element || !anchor) { return; }
    let disposed = false, animation: Animation | undefined, timer: number | undefined, next = 1;
    let paused = false, near = false, holding = false, remaining = 0, holdStarted = 0;
    let route = companionExplorationRoute({ width: innerWidth, height: innerHeight }, anchor.getBoundingClientRect(), document.querySelector('.composer-box')?.getBoundingClientRect());
    let position: ExplorationPoint = route[0] ?? { x: 8, y: 72 };
    const writePosition = () => { element.style.transform = `translate(${position.x}px, ${position.y}px)`; };
    const composerFocused = () => Boolean(document.activeElement?.closest('.composer, .companion-explorer'));
    const schedule = (delay: number) => { remaining = delay; holdStarted = performance.now(); holding = true; timer = window.setTimeout(travel, delay); };
    const travel = () => {
      if (disposed || paused || route.length < 2) { return; }
      holding = false;
      const target = route[next];
      setLocomotion(target.movement);
      const current = element.animate([{ transform: `translate(${position.x}px, ${position.y}px)` }, { transform: `translate(${target.x}px, ${target.y}px)` }], { duration: explorationTravelDuration(position, target), easing: 'linear', fill: 'forwards' });
      animation = current;
      current.finished.then(() => {
        if (disposed || animation !== current) { return; }
        position = { x: target.x, y: target.y }; writePosition();
        animation = undefined; current.cancel(); setLocomotion(target.rest);
        next = next + 1 >= route.length ? 1 : next + 1;
        schedule(target.hold || 150);
      }).catch(() => {});
    };
    const refreshPause = () => {
      const shouldPause = near || composerFocused();
      if (shouldPause === paused) { return; }
      paused = shouldPause;
      element.dataset.paused = String(paused);
      if (paused) {
        animation?.pause(); clearTimeout(timer);
        if (holding) { remaining = Math.max(0, remaining - (performance.now() - holdStarted)); }
      } else if (animation) { animation.play(); }
      else { schedule(remaining || 900); }
      for (const limb of element.querySelectorAll('.ghost-body, .ghost-shell, .ghost-hand, .ghost-foot, .ghost-shadow')) {
        for (const motion of limb.getAnimations()) { if (paused) { motion.pause(); } else { motion.play(); } }
      }
    };
    const pointer = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      near = event.clientX >= rect.left - 28 && event.clientX <= rect.right + 28 && event.clientY >= rect.top - 28 && event.clientY <= rect.bottom + 28;
      refreshPause();
    };
    const focus = () => { queueMicrotask(() => { if (!disposed) { refreshPause(); } }); };
    const reset = () => {
      clearTimeout(timer); animation?.cancel(); animation = undefined;
      route = companionExplorationRoute({ width: innerWidth, height: innerHeight }, anchor.getBoundingClientRect(), document.querySelector('.composer-box')?.getBoundingClientRect());
      if (!route.length) { setActive(false); return; }
      position = route[0]; next = 1; writePosition(); setLocomotion('none');
      paused = false; near = false; schedule(2800); refreshPause();
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { stopCallback.current?.(); setActive(false); } };
    const observer = new ResizeObserver(reset);
    observer.observe(anchor);
    const composer = document.querySelector('.composer-box');
    if (composer) { observer.observe(composer); }
    const viewport = document.querySelector('.body');
    if (viewport) { observer.observe(viewport); }
    window.addEventListener('resize', reset);
    window.addEventListener('scroll', reset, true);
    document.addEventListener('pointermove', pointer, { passive: true });
    document.addEventListener('focusin', focus); document.addEventListener('focusout', focus); document.addEventListener('keydown', key);
    reset();
    return () => {
      disposed = true; clearTimeout(timer); animation?.cancel(); observer.disconnect();
      window.removeEventListener('resize', reset); document.removeEventListener('pointermove', pointer);
      window.removeEventListener('scroll', reset, true);
      document.removeEventListener('focusin', focus); document.removeEventListener('focusout', focus); document.removeEventListener('keydown', key);
    };
  }, [active, enabled]);
  return { home, explorer, active: enabled && active, locomotion };
}
