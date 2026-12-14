import { useEffect, useRef, type RefObject } from 'react';
import type { ActivityPhase } from '../api/agentActivity';
import { companionAnimation, type CompanionLocomotion, type CompanionReaction } from '../lib/companionAnimation';
import { companionBlendFrames, COMPANION_BLEND_DURATION_MS, type CompanionPose } from '../lib/companionMovement';

function currentPose(part: SVGElement) {
  const style = getComputedStyle(part), matrix = new DOMMatrixReadOnly(style.transform);
  const scaleX = Math.hypot(matrix.a, matrix.b) || 1;
  return { pose: [matrix.e, matrix.f, Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, scaleX,
    (matrix.a * matrix.d - matrix.b * matrix.c) / scaleX] as CompanionPose, opacity: Number(style.opacity) };
}

export function useCompanionAnimation(target: RefObject<SVGSVGElement | null>, motion: boolean,
  phase: ActivityPhase, reaction: CompanionReaction, locomotion: CompanionLocomotion) {
  const performed = useRef<CompanionReaction>('none');
  const previous = useRef(new Map<string, ReturnType<typeof currentPose>>());
  useEffect(() => {
    const element = target.current;
    if (!element || typeof element.animate !== 'function') { return; }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let animations: Animation[] = [];
    const parts = new Map<string, SVGElement>();
    let version = 0;
    if (reaction === 'none') { performed.current = 'none'; }
    const stop = () => {
      version++;
      if (animations.length) { previous.current = new Map([...parts].map(([limb, part]) => [limb, currentPose(part)])); }
      for (const animation of animations) { animation.cancel(); }
      animations = [];
      parts.clear();
      delete element.dataset.choreography;
      delete element.dataset.blending;
    };
    const update = () => {
      stop();
      if (!motion || reduced.matches || document.hidden || (reaction !== 'none' && performed.current === reaction)) {
        previous.current.clear(); element.dataset.choreography = 'paused'; return;
      }
      const sequence = companionAnimation(phase, reaction, locomotion);
      element.dataset.choreography = 'active';
      const started = document.timeline.currentTime, currentVersion = version;
      for (const [limb, frames] of Object.entries(sequence.frames)) {
        const part = element.querySelector<SVGElement>('.ghost-' + limb);
        if (!part) { continue; }
        parts.set(limb, part);
        const loop = part.animate(frames, { duration: sequence.duration, iterations: sequence.iterations, fill: 'both', easing: 'linear' });
        if (started !== null) { loop.startTime = started; }
        animations.push(loop);
        const from = previous.current.get(limb);
        if (!from) { continue; }
        element.dataset.blending = 'true';
        const entry = part.animate(companionBlendFrames(frames, from, sequence.duration),
          { duration: COMPANION_BLEND_DURATION_MS, easing: 'linear' });
        if (started !== null) { entry.startTime = started; }
        animations.push(entry);
        entry.onfinish = () => { entry.cancel(); if (version === currentVersion) { delete element.dataset.blending; } };
      }
      if (reaction !== 'none') { performed.current = reaction; }
    };
    update();
    reduced.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    return () => { stop(); reduced.removeEventListener('change', update); document.removeEventListener('visibilitychange', update); };
  }, [target, motion, phase, reaction, locomotion]);
}
