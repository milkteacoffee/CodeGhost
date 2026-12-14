export const COMPANION_MOVEMENT_PREVIEWS = [
  { id: 'walk', label: '连贯行走' },
  { id: 'run', label: '轻快奔跑' },
  { id: 'run-in-place', label: '原地奔跑' },
  { id: 'jump', label: '蓄力跳跃' },
  { id: 'stretch', label: '伸展放松' },
] as const;
export type CompanionMovement = typeof COMPANION_MOVEMENT_PREVIEWS[number]['id'];
export type CompanionPose = readonly [number, number, number, number?, number?];
export const COMPANION_BLEND_DURATION_MS = 240;
const BLEND_SAMPLES = 24;
const REST_DURATION_MS = 1200;
const MOVEMENT_SEQUENCE: readonly CompanionMovement[] = ['walk', 'run', 'run-in-place', 'jump', 'stretch'];
const clampUnit = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => value * value * (3 - 2 * value);
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const mixAngle = (from: number, to: number, amount: number) => from + ((to - from + 540) % 360 - 180) * amount;

export function isCompanionMovement(value: unknown): value is CompanionMovement {
  return COMPANION_MOVEMENT_PREVIEWS.some(item => item.id === value);
}

export function companionTransform(pose: CompanionPose): string {
  const [horizontal, vertical, angle, scaleX = 1, scaleY = scaleX] = pose;
  return `translate(${horizontal.toFixed(3)}px, ${vertical.toFixed(3)}px) rotate(${angle.toFixed(3)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
}

export function companionMovementDuration(movement: CompanionMovement): number {
  switch (movement) {
    case 'run': case 'run-in-place': return 800;
    case 'jump': return 1800;
    case 'stretch': return 3200;
    default: return 1400;
  }
}

function jumpPose(offset: number) {
  const track = [[0, 0, 1, 1], [.13, 7, 1.07, .89], [.27, -23, .96, 1.07], [.49, -38, 1, 1],
    [.72, -18, .98, 1.04], [.85, 6, 1.08, .9], [1, 0, 1, 1]];
  const index = Math.min(track.length - 2, track.findIndex((point, step) => step > 0 && offset <= point[0]) - 1);
  const from = track[Math.max(0, index)], to = track[Math.max(0, index) + 1];
  const progress = smooth(clampUnit((offset - from[0]) / (to[0] - from[0])));
  const vertical = mix(from[1], to[1], progress);
  const airborne = clampUnit(-vertical / 38);
  return { body: [0, vertical, 0, mix(from[2], to[2], progress), mix(from[3], to[3], progress)] as CompanionPose,
    leftHand: [-8 * airborne, -23 * airborne, -105 * airborne] as CompanionPose,
    rightHand: [8 * airborne, -23 * airborne, 105 * airborne] as CompanionPose,
    leftFoot: [-5 * airborne, -8 * airborne, -24 * airborne] as CompanionPose,
    rightFoot: [5 * airborne, -8 * airborne, 24 * airborne] as CompanionPose };
}

export function companionMovementPose(movement: CompanionMovement, progress: number) {
  const offset = clampUnit(progress);
  if (movement === 'jump') { return jumpPose(offset); }
  const cycle = offset * Math.PI * 2, wave = Math.sin(cycle);
  if (movement === 'stretch') {
    const reach = (1 - Math.cos(cycle)) / 2;
    return { body: [0, -5 * reach, 3 * Math.sin(cycle) * reach, 1 - .035 * reach, 1 + .065 * reach] as CompanionPose,
      leftHand: [-8 * reach, -26 * reach, -130 * reach] as CompanionPose,
      rightHand: [8 * reach, -26 * reach, 130 * reach] as CompanionPose,
      leftFoot: [-2 * reach, 0, -8 * reach] as CompanionPose, rightFoot: [2 * reach, 0, 8 * reach] as CompanionPose };
  }
  const running = movement !== 'walk', stationary = movement === 'run-in-place';
  const stride = running ? stationary ? 12 : 18 : 10;
  const lift = running ? stationary ? 23 : 17 : 8;
  const swing = running ? 48 : 30;
  return { body: [.8 * wave, -3 - (1 - Math.cos(cycle * 2)) * (running ? 3.4 : 1.5), (running ? 5 : 1.5) + 2 * wave] as CompanionPose,
    leftHand: [4 * wave, -4 - 7 * wave, -swing * wave] as CompanionPose,
    rightHand: [-4 * wave, -4 + 7 * wave, swing * wave] as CompanionPose,
    leftFoot: [stride * wave, -lift * Math.max(0, Math.cos(cycle)) ** 2, 32 * wave] as CompanionPose,
    rightFoot: [-stride * wave, -lift * Math.max(0, -Math.cos(cycle)) ** 2, -32 * wave] as CompanionPose };
}

function framePose(frame: Keyframe): CompanionPose {
  const match = String(frame.transform).match(/^translate\(([-\d.]+)px, ([-\d.]+)px\) rotate\(([-\d.]+)deg\) scale\(([-\d.]+)(?:, ([-\d.]+))?\)$/);
  if (!match) { throw new Error('精灵姿态采样格式不匹配'); }
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5] ?? match[4])];
}

function mixPose(from: CompanionPose, to: CompanionPose, amount: number): CompanionPose {
  return [mix(from[0], to[0], amount), mix(from[1], to[1], amount), mixAngle(from[2], to[2], amount),
    mix(from[3] ?? 1, to[3] ?? 1, amount), mix(from[4] ?? from[3] ?? 1, to[4] ?? to[3] ?? 1, amount)];
}

export function companionBlendFrames(frames: Keyframe[], previous: { pose: CompanionPose; opacity: number }, duration: number): Keyframe[] {
  return Array.from({ length: BLEND_SAMPLES + 1 }, (_, index) => {
    const offset = index / BLEND_SAMPLES;
    const position = offset * COMPANION_BLEND_DURATION_MS / duration * (frames.length - 1);
    const before = Math.floor(position), after = Math.min(frames.length - 1, before + 1);
    const target = mixPose(framePose(frames[before]), framePose(frames[after]), position - before);
    const opacity = mix(Number(frames[before].opacity ?? 1), Number(frames[after].opacity ?? 1), position - before);
    return { offset, transform: companionTransform(mixPose(previous.pose, target, smooth(offset))),
      opacity: mix(previous.opacity, opacity, smooth(offset)) };
  });
}

export function companionTravelPlan(segment: number, bound: number, origin: number) {
  let movement = MOVEMENT_SEQUENCE[segment % MOVEMENT_SEQUENCE.length];
  if (bound < 8 && (movement === 'walk' || movement === 'run')) { movement = 'run-in-place'; }
  const traveling = movement === 'walk' || movement === 'run';
  const destination = traveling ? origin > 0 ? -bound : origin < 0 ? bound : -bound : origin;
  const cycleDuration = companionMovementDuration(movement);
  const cycles = traveling ? Math.max(1, Math.ceil(Math.abs(destination - origin) / (movement === 'run' ? 54 : 26) * 1000 / cycleDuration))
    : movement === 'run-in-place' ? 3 : 1;
  return { movement, destination, duration: cycleDuration * cycles, rest: REST_DURATION_MS };
}

export function companionTravelFrames(origin: number, destination: number, samples: number): Keyframe[] {
  return Array.from({ length: samples }, (_, index) => {
    const offset = index / (samples - 1);
    return { offset, transform: `translateX(${mix(origin, destination, smooth(offset)).toFixed(3)}px)` };
  });
}
