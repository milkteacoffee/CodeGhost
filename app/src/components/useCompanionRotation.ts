import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { clampCompanionView, companionProjection, COMPANION_DRAG_THRESHOLD, DEFAULT_COMPANION_VIEW,
  dragCompanionView, type CompanionView } from '../lib/companionRotation';

export function useCompanionRotation(motion: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<number | undefined>(undefined);
  const view = useRef<CompanionView>({ ...DEFAULT_COMPANION_VIEW });
  const pending = useRef(view.current);
  const drag = useRef<{ id: number; x: number; y: number; view: CompanionView; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const reducedMotion = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)'), []);
  const draw = useCallback((next: CompanionView) => {
    pending.current = next;
    if (frame.current !== undefined) { return; }
    frame.current = window.requestAnimationFrame(() => {
      frame.current = undefined;
      const target = button.current;
      if (!target) { return; }
      for (const [key, value] of Object.entries(companionProjection(pending.current))) {
        target.style.setProperty(key, value);
      }
      target.dataset.viewYaw = String(pending.current.yaw);
      target.dataset.viewPitch = String(pending.current.pitch);
    });
  }, []);
  const resetLook = useCallback(() => draw(view.current), [draw]);
  const rotate = useCallback((yaw: number, pitch = 0) => {
    view.current = clampCompanionView({ yaw: view.current.yaw + yaw, pitch: view.current.pitch + pitch });
    draw(view.current);
  }, [draw]);
  const reset = useCallback(() => { view.current = { ...DEFAULT_COMPANION_VIEW }; draw(view.current); }, [draw]);
  const cancelDrag = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    if (active) {
      view.current = active.view;
      suppressClick.current = active.moved;
      button.current?.removeAttribute('data-rotating');
      if (button.current?.hasPointerCapture(active.id)) { button.current.releasePointerCapture(active.id); }
    }
    draw(view.current);
  }, [draw]);
  useEffect(() => {
    draw(view.current);
    const visibility = () => { if (document.hidden) { cancelDrag(); } };
    reducedMotion.addEventListener('change', resetLook);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', cancelDrag);
    return () => {
      reducedMotion.removeEventListener('change', resetLook);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', cancelDrag);
      window.cancelAnimationFrame(frame.current ?? 0);
      frame.current = undefined;
      drag.current = null;
    };
  }, [draw, cancelDrag, reducedMotion, resetLook]);
  useEffect(() => { if (!motion) { resetLook(); } }, [motion, resetLook]);
  const followPointer = (event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (active) {
      if (active.id !== event.pointerId) { return; }
      const deltaX = event.clientX - active.x, deltaY = event.clientY - active.y;
      if (!active.moved && Math.hypot(deltaX, deltaY) < COMPANION_DRAG_THRESHOLD) { return; }
      active.moved = true;
      suppressClick.current = true;
      view.current = dragCompanionView(active.view, deltaX, deltaY);
      draw(view.current);
      return;
    }
    if (!motion || reducedMotion.matches || event.pointerType === 'touch' || event.buttons || document.hidden) { return; }
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) { return; }
    const offsetX = Math.max(-1, Math.min(1, (event.clientX - bounds.left) / bounds.width * 2 - 1));
    const offsetY = Math.max(-1, Math.min(1, (event.clientY - bounds.top) / bounds.height * 2 - 1));
    draw(clampCompanionView({ yaw: view.current.yaw + offsetX * 4, pitch: view.current.pitch - offsetY * 2 }));
  };
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) { return; }
    suppressClick.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view: { ...view.current }, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.rotating = 'true';
    draw(view.current);
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== event.pointerId) { return; }
    suppressClick.current = drag.current.moved;
    drag.current = null;
    event.currentTarget.removeAttribute('data-rotating');
    if (event.currentTarget.hasPointerCapture(event.pointerId)) { event.currentTarget.releasePointerCapture(event.pointerId); }
    draw(view.current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) { return; }
    const offsets: Record<string, [number, number]> = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, 4], ArrowDown: [0, -4] };
    if (offsets[event.key]) { event.preventDefault(); event.stopPropagation(); rotate(...offsets[event.key]); }
    else if (event.key === 'Home') { event.preventDefault(); event.stopPropagation(); reset(); }
    else if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); cancelDrag(); }
  };
  const allowPat = (keyboard: boolean) => {
    const allowed = keyboard || !suppressClick.current;
    suppressClick.current = false;
    return allowed;
  };
  return { button, rotate, reset, resetLook, followPointer, onKeyDown, allowPat,
    handlers: { onPointerDown, onPointerMove: followPointer, onPointerUp,
      onPointerLeave: () => { if (!drag.current) { resetLook(); } },
      onPointerCancel: cancelDrag, onLostPointerCapture: cancelDrag, onBlur: cancelDrag, onKeyDown } };
}
