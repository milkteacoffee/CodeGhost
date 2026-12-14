import type { CompanionLocomotion } from './companionAnimation';

export interface ExplorationPoint { x: number; y: number }
export interface ExplorationRect extends ExplorationPoint { width: number; height: number }
export interface ExplorationStop extends ExplorationPoint { movement: CompanionLocomotion; rest: CompanionLocomotion; hold: number }
export const EXPLORER_SIZE = { width: 120, height: 108 };

export function companionExplorationRoute(viewport: { width: number; height: number }, home: ExplorationRect, composer?: ExplorationRect): ExplorationStop[] {
  const values = [viewport.width, viewport.height, home.x, home.y, home.width, home.height];
  if (!values.every(Number.isFinite) || viewport.width < 600 || viewport.height < 420 || home.width <= 0 || home.height <= 0) { return []; }
  const left = 8, right = viewport.width - EXPLORER_SIZE.width - 8;
  const top = 72, bottom = viewport.height - EXPLORER_SIZE.height - 12;
  const clamp = (point: ExplorationPoint) => ({ x: Math.max(left, Math.min(right, point.x)), y: Math.max(top, Math.min(bottom, point.y)) });
  const origin = clamp({ x: home.x + (home.width - EXPLORER_SIZE.width) / 2, y: home.y + 20 });
  const stops: ExplorationStop[] = [];
  const add = (point: ExplorationPoint, movement: CompanionLocomotion, rest: CompanionLocomotion = 'none', hold = 0) => { stops.push({ ...clamp(point), movement, rest, hold }); };
  add(origin, 'none');
  add({ x: right, y: origin.y }, 'walk');
  if (composer && [composer.x, composer.y, composer.width, composer.height].every(Number.isFinite) && composer.width >= 280 && composer.height > 0
    && composer.x >= 0 && composer.x + composer.width <= viewport.width && composer.y >= top + EXPLORER_SIZE.height && composer.y < viewport.height) {
    const ledge = composer.y - 82;
    const end = Math.min(right, composer.x + composer.width - EXPLORER_SIZE.width - 18);
    const start = Math.max(left, composer.x + 18);
    add({ x: right, y: ledge }, 'climb', 'cling', 1800);
    add({ x: end, y: ledge }, 'walk');
    add({ x: start, y: ledge }, 'walk', 'perch', 12000);
    add({ x: end, y: ledge }, 'run');
    add({ x: right, y: ledge }, 'walk');
  }
  add({ x: right, y: top }, 'climb', 'cling', 6000);
  add({ x: right, y: bottom }, 'climb', 'perch', 8000);
  add({ x: right, y: origin.y }, 'climb');
  add(origin, 'walk', 'none', 16000);
  return stops;
}

export function explorationTravelDuration(origin: ExplorationPoint, target: ExplorationStop): number {
  const distance = Math.hypot(target.x - origin.x, target.y - origin.y);
  return Math.max(500, distance / (target.movement === 'run' ? 100 : target.movement === 'climb' ? 50 : 70) * 1000);
}
