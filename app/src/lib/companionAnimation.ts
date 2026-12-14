import type { ActivityPhase } from '../api/agentActivity';
import type { CompanionInteraction } from '../data/companionRelationship';
import { companionMovementDuration, companionMovementPose, companionTransform, isCompanionMovement, type CompanionMovement } from './companionMovement';

export const COMPANION_ANIMATION_SAMPLES = 144;
export type CompanionLocomotion = 'none' | CompanionMovement | 'climb' | 'cling' | 'perch';
export type CompanionReaction = CompanionInteraction | 'celebrate' | 'none';
export type CompanionLimb = 'body' | 'shell' | 'hand-left' | 'hand-right' | 'foot-left' | 'foot-right' | 'shadow';
const cache = new Map<string, Readonly<CompanionAnimation>>();
export interface CompanionAnimation {
  frames: Record<CompanionLimb, Keyframe[]>;
  duration: number;
  iterations: number;
  kind: string;
}
const transform = (horizontal: number, vertical: number, angle: number, scale = 1) =>
  companionTransform([horizontal, vertical, angle, scale]);

export function companionAnimation(phase: ActivityPhase, reaction: CompanionReaction, locomotion: CompanionLocomotion): Readonly<CompanionAnimation> {
  const joy = reaction === 'celebrate' || reaction === 'cheer';
  const kind = reaction !== 'none' ? reaction : locomotion !== 'none' ? locomotion : phase;
  const key = kind + ':' + phase;
  const existing = cache.get(key);
  if (existing) { return existing; }
  const frames: CompanionAnimation['frames'] = { body: [], shell: [], 'hand-left': [], 'hand-right': [], 'foot-left': [], 'foot-right': [], shadow: [] };
  const moving = reaction === 'none' && locomotion !== 'none';
  const working = ['coding', 'running', 'reading', 'verifying', 'responding'].includes(phase);
  for (let index = 0; index < COMPANION_ANIMATION_SAMPLES; index++) {
    const offset = index / (COMPANION_ANIMATION_SAMPLES - 1);
    const cycle = offset * Math.PI * 2;
    const wave = Math.sin(cycle), bounce = Math.sin(cycle * 2);
    let horizontal = 0, vertical = -4 * (1 - Math.cos(cycle)), angle = 2 * wave;
    let left = [0, 0, 0], right = [0, 0, 0], feet = 3 * wave;
    if (phase === 'thinking') {
      horizontal = 6 * wave; vertical = -5 * (1 - Math.cos(cycle)); angle = 10 * wave;
      left = [6, 4 + 3 * wave, -24]; right = [-30 + 5 * wave, -26 + 7 * wave, 48 + 15 * wave];
    } else if (working) {
      vertical = -5 - 5 * bounce; angle = 5 * wave;
      left = [24 + 6 * wave, 9 + 10 * bounce, -38 + 22 * wave];
      right = [-28 - 10 * wave, 9 - 11 * bounce, 36 - 24 * wave];
      if (phase === 'reading') { left = [25, 17, -32]; right = [-32 + 18 * wave, 8 + 12 * wave, 42 + 20 * wave]; }
      if (phase === 'verifying') { left = [15, 14, -25]; right = [-12 - 14 * wave, 14 + 15 * wave, -24 + 18 * wave]; }
      if (phase === 'responding') { left = [26, 24, -36]; right = [-26, 15 - 12 * wave, 36 + 16 * wave]; }
    }
    if (moving) {
      if (locomotion === 'climb' || locomotion === 'cling') {
        const grip = locomotion === 'cling' ? 0 : wave;
        horizontal = 3 * grip; vertical = -4 - 7 * grip; angle = -12 + 5 * grip;
        left = [-8 + 5 * grip, -25 - 18 * grip, -115 - 28 * grip];
        right = [4 - 5 * grip, -25 + 18 * grip, 115 - 28 * grip]; feet = 34 * grip;
      } else if (locomotion === 'perch') {
        horizontal = 0; vertical = 12 + 2 * wave; angle = -76 + 2 * wave;
        left = [12, 12 + 2 * wave, -55]; right = [-14, 14 - 2 * wave, 55]; feet = 8 * wave;
      }
    } else if (joy) {
      const jump = Math.sin(cycle) ** 2;
      horizontal = 10 * wave; vertical = -30 * jump; angle = 15 * wave;
      left = [4 - 9 * jump, -20 * jump, -105 * jump]; right = [-4 + 9 * jump, -20 * jump, 105 * jump]; feet = 24 * wave;
    } else if (reaction === 'hello' || reaction === 'highFive') {
      angle = 7 * wave; left = [0, -4, -15]; right = [4, -22 - 8 * wave, -115 + 24 * wave];
    } else if (reaction === 'pat') {
      vertical = 5 * (1 - Math.cos(cycle)); angle = 9 * wave;
      left = [12, -8, -35 - 12 * wave]; right = [-12, -8, 35 + 12 * wave];
    } else if (reaction === 'comfort') {
      horizontal = 5 * wave; angle = 8 * wave; left = [20, 8, -40]; right = [-20, 8, 40];
    } else if (['waiting', 'stopping', 'stopped', 'error', 'attention'].includes(phase)) {
      horizontal = 0; vertical = 0; angle = 0; feet = 0;
      left = [16, 10, -55]; right = [-16, 10, 55];
    }
    const pose = moving && isCompanionMovement(locomotion) ? companionMovementPose(locomotion, offset) : undefined;
    frames.body.push({ offset, transform: pose ? companionTransform(pose.body) : transform(horizontal, vertical, angle) });
    frames.shell.push({ offset, transform: transform(0, 0, phase === 'thinking' ? -7 + 4 * wave : 0) });
    frames['hand-left'].push({ offset, transform: pose ? companionTransform(pose.leftHand) : transform(left[0], left[1], left[2]) });
    frames['hand-right'].push({ offset, transform: pose ? companionTransform(pose.rightHand) : transform(right[0], right[1], right[2]) });
    frames['foot-left'].push({ offset, transform: pose ? companionTransform(pose.leftFoot) : transform(0, -Math.max(0, wave) * (moving ? 8 : 2), feet) });
    frames['foot-right'].push({ offset, transform: pose ? companionTransform(pose.rightFoot) : transform(0, Math.min(0, wave) * (moving ? 8 : 2), -feet) });
    const height = pose?.body[1] ?? vertical;
    frames.shadow.push({ offset, transform: transform(horizontal * .5, 0, 0, 1 + height * .009), opacity: .85 + height * .012 });
  }
  const result = { frames, duration: moving ? isCompanionMovement(locomotion) ? companionMovementDuration(locomotion) : locomotion === 'perch' || locomotion === 'cling' ? 4200 : 1400 : joy ? 2800 : working ? 1800 : 3200,
    iterations: reaction === 'none' ? Infinity : 1, kind };
  if (cache.size >= 32) { cache.clear(); }
  cache.set(key, result);
  return result;
}

export function companionRoamBounds(width: number, characterWidth: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(characterWidth)) { return 0; }
  return Math.max(0, Math.min(56, (width - characterWidth) / 2 - 6));
}
