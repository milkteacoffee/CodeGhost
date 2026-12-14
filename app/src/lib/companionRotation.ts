export interface CompanionView {
  yaw: number;
  pitch: number;
}

export const COMPANION_YAW_LIMIT = 32;
export const COMPANION_PITCH_LIMIT = 14;
export const COMPANION_DRAG_THRESHOLD = 5;
export const DEFAULT_COMPANION_VIEW: Readonly<CompanionView> = { yaw: -7, pitch: 0 };
const YAW_PER_PIXEL = .36;
const PITCH_PER_PIXEL = .28;

export function clampCompanionView(view: CompanionView): CompanionView {
  const clamp = (value: number, limit: number) => Number.isFinite(value)
    ? Math.max(-limit, Math.min(limit, value)) : 0;
  return { yaw: clamp(view.yaw, COMPANION_YAW_LIMIT), pitch: clamp(view.pitch, COMPANION_PITCH_LIMIT) };
}

export function dragCompanionView(origin: CompanionView, deltaX: number, deltaY: number): CompanionView {
  return clampCompanionView({ yaw: origin.yaw + deltaX * YAW_PER_PIXEL,
    pitch: origin.pitch - deltaY * PITCH_PER_PIXEL });
}

export function companionProjection(view: CompanionView): Record<string, string> {
  const safe = clampCompanionView(view);
  const yaw = Math.sin(safe.yaw * Math.PI / 180);
  const pitch = Math.sin(safe.pitch * Math.PI / 180);
  return {
    '--ghost-tilt-y': safe.yaw + 'deg', '--ghost-tilt-x': safe.pitch + 'deg',
    '--ghost-volume-x': -yaw * 26 + 'px', '--ghost-volume-y': pitch * 20 + 'px',
    '--ghost-face-x': yaw * 9 + 'px', '--ghost-face-y': -pitch * 9 + 'px',
    '--ghost-front-x': yaw * 4 + 'px', '--ghost-front-y': -pitch * 4 + 'px',
    '--ghost-look-x': yaw * 3 + 'px', '--ghost-look-y': -pitch * 2 + 'px',
  };
}
