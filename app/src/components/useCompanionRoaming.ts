import { useEffect, useRef, useState } from 'react';
import { companionRoamBounds, COMPANION_ANIMATION_SAMPLES, type CompanionLocomotion } from '../lib/companionAnimation';
import { companionTravelFrames, companionTravelPlan } from '../lib/companionMovement';

const ROAM_START_DELAY_MS = 1800;

export function useCompanionRoaming(enabled: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const mover = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const [locomotion, setLocomotion] = useState<CompanionLocomotion>('none');
  useEffect(() => {
    const element = mover.current, container = stage.current;
    if (!element || !container || typeof element.animate !== 'function') { return; }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let animation: Animation | undefined;
    let timer: number | undefined;
    let disposed = false, segment = 0;
    const stop = () => {
      clearTimeout(timer);
      if (animation) {
        position.current = new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
        animation.cancel(); animation = undefined;
      }
      const bound = companionRoamBounds(container.clientWidth, element.clientWidth);
      position.current = Math.max(-bound, Math.min(bound, position.current));
      element.style.transform = `translateX(${position.current}px)`;
      if (!disposed) { setLocomotion('none'); }
    };
    const travel = () => {
      if (disposed || !enabled || reduced.matches || document.hidden) { return; }
      const bound = companionRoamBounds(container.clientWidth, element.clientWidth);
      const plan = companionTravelPlan(segment, bound, position.current);
      setLocomotion(plan.movement);
      animation = element.animate(companionTravelFrames(position.current, plan.destination, COMPANION_ANIMATION_SAMPLES),
        { duration: plan.duration, easing: 'linear', fill: 'forwards' });
      const currentAnimation = animation;
      animation.finished.then(() => {
        if (disposed || animation !== currentAnimation) { return; }
        position.current = plan.destination;
        element.style.transform = `translateX(${plan.destination}px)`;
        animation?.cancel(); animation = undefined;
        setLocomotion('none'); segment++;
        timer = window.setTimeout(travel, plan.rest);
      }).catch(() => {});
    };
    const restart = () => { stop(); timer = window.setTimeout(travel, ROAM_START_DELAY_MS); };
    const observer = new ResizeObserver(restart);
    observer.observe(container);
    reduced.addEventListener('change', restart);
    document.addEventListener('visibilitychange', restart);
    restart();
    return () => { disposed = true; stop(); observer.disconnect(); reduced.removeEventListener('change', restart); document.removeEventListener('visibilitychange', restart); };
  }, [enabled]);
  return { stage, mover, locomotion };
}
