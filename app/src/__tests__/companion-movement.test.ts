import assert from 'node:assert/strict';
import test from 'node:test';
import { companionAnimation, COMPANION_ANIMATION_SAMPLES } from '../lib/companionAnimation';
import { companionBlendFrames, companionMovementDuration, companionMovementPose, companionTransform,
  companionTravelFrames, companionTravelPlan, COMPANION_BLEND_DURATION_MS, COMPANION_MOVEMENT_PREVIEWS,
  isCompanionMovement, type CompanionPose } from '../lib/companionMovement';

const numbers = (frame: Keyframe) => String(frame.transform).match(/-?\d+(?:\.\d+)?/g)!.map(Number);
const close = (actual: number, expected: number, tolerance = .002) => assert(Math.abs(actual - expected) <= tolerance,
  actual + ' should be close to ' + expected);

test('all five movements retain 144 finite loop-continuous poses for every limb', () => {
  for (const { id } of COMPANION_MOVEMENT_PREVIEWS) {
    assert(isCompanionMovement(id));
    const sequence = companionAnimation('idle', 'none', id);
    assert.equal(sequence.duration, companionMovementDuration(id));
    assert.equal(sequence.iterations, Infinity);
    for (const frames of Object.values(sequence.frames)) {
      assert.equal(frames.length, COMPANION_ANIMATION_SAMPLES);
      const first = numbers(frames[0]), last = numbers(frames.at(-1)!);
      first.forEach((value, index) => close(last[index], value));
      frames.forEach(frame => assert(numbers(frame).every(Number.isFinite)));
    }
    const firstPose = companionMovementPose(id, -1), lastPose = companionMovementPose(id, 2);
    for (const limb of Object.keys(firstPose) as (keyof typeof firstPose)[]) {
      firstPose[limb].forEach((value, index) => close(lastPose[limb][index]!, value!));
    }
  }
  assert(!isCompanionMovement('none') && !isCompanionMovement(null) && !isCompanionMovement('coding'));
});

test('walking and running plant alternating feet, counter-swing arms and avoid bounce cusps', () => {
  for (const id of ['walk', 'run', 'run-in-place'] as const) {
    const start = companionMovementPose(id, 0), half = companionMovementPose(id, .5);
    assert(start.leftFoot[1] < -7 && Math.abs(start.rightFoot[1]) < .001);
    assert(half.rightFoot[1] < -7 && Math.abs(half.leftFoot[1]) < .001);
    const quarter = companionMovementPose(id, .25);
    assert(quarter.leftFoot[0] > 0 && quarter.rightFoot[0] < 0);
    assert(quarter.leftHand[2] < 0 && quarter.rightHand[2] > 0);
    for (const boundary of [0, .125, .25, .5, .75, .875, 1]) {
      const before = companionMovementPose(id, boundary - .0001).body[1];
      const after = companionMovementPose(id, boundary + .0001).body[1];
      assert(Math.abs(after - before) < .01);
    }
  }
  assert(companionMovementPose('run-in-place', 0).leftFoot[1] < companionMovementPose('run', 0).leftFoot[1]);
});

test('jump has anticipation, lift, apex, soft landing and neutral recovery; stretch reaches overhead', () => {
  const crouch = companionMovementPose('jump', .13), apex = companionMovementPose('jump', .49);
  const landing = companionMovementPose('jump', .85), end = companionMovementPose('jump', 1);
  assert(crouch.body[1] > 6 && crouch.body[4]! < .9);
  assert(apex.body[1] < -37 && apex.leftHand[2] < -100 && apex.rightFoot[2] > 20);
  assert(landing.body[1] > 5 && landing.body[3]! > 1.07 && landing.body[4]! < .91);
  close(end.body[1], 0); close(end.body[3]!, 1); close(end.body[4]!, 1);
  const stretch = companionMovementPose('stretch', .5);
  assert(stretch.body[4]! > 1.06 && stretch.leftHand[2] < -125);
  const heights = companionAnimation('idle', 'none', 'jump').frames.body.map(frame => numbers(frame)[1]);
  assert(heights.every((value, index) => index === 0 || Math.abs(value - heights[index - 1]) < 4));
});

test('pose formatter and entry blending preserve live pose then join the advancing loop, not its first frame', () => {
  assert.match(companionTransform([1, 2, 3]), /scale\(1.0000, 1.0000\)/);
  assert.match(companionTransform([1, 2, 3, 2]), /scale\(2.0000, 2.0000\)/);
  const previous = { pose: [4, -11, 12, .93, 1.04] as CompanionPose, opacity: .42 };
  const sequence = companionAnimation('idle', 'none', 'jump');
  const blended = companionBlendFrames(sequence.frames.body, previous, sequence.duration);
  assert.equal(blended.length, 25); assert.equal(blended[0].offset, 0); assert.equal(blended.at(-1)!.offset, 1);
  previous.pose.forEach((value, index) => close(numbers(blended[0])[index], value!));
  close(Number(blended[0].opacity), .42); close(Number(blended.at(-1)!.opacity), 1);
  const targetPosition = COMPANION_BLEND_DURATION_MS / sequence.duration * (COMPANION_ANIMATION_SAMPLES - 1);
  const before = Math.floor(targetPosition), amount = targetPosition - before;
  const expected = numbers(sequence.frames.body[before])[1] * (1 - amount) + numbers(sequence.frames.body[before + 1])[1] * amount;
  close(numbers(blended.at(-1)!)[1], expected);
  assert.notEqual(numbers(blended.at(-1)!)[1], numbers(sequence.frames.body[0])[1]);
  assert.throws(() => companionBlendFrames([{ transform: 'invalid' }], previous, 1000), /格式不匹配/);
});

test('blending takes the short rotation path and supports legacy uniform frames and shadow opacity', () => {
  const frames = [{ transform: 'translate(0px, 0px) rotate(-179deg) scale(1)', opacity: .2 },
    { transform: 'translate(0px, 0px) rotate(-179deg) scale(1)', opacity: .8 }];
  const blend = companionBlendFrames(frames, { pose: [0, 0, 179], opacity: 1 }, 800);
  assert(numbers(blend[12])[2] > 179 && numbers(blend[12])[2] < 182);
  close(Number(blend.at(-1)!.opacity), .38);
  const single = companionBlendFrames([frames[0]], { pose: [0, 0, 0, 1], opacity: 1 }, 1000);
  close(Number(single.at(-1)!.opacity), .2);
});

test('autonomous travel alternates sides and adds bounded stationary exercise with whole gait cycles', () => {
  let origin = 0;
  for (let segment = 0; segment < 10; segment++) {
    const plan = companionTravelPlan(segment, 54, origin);
    assert(plan.destination >= -54 && plan.destination <= 54);
    assert.equal(plan.duration % companionMovementDuration(plan.movement), 0);
    assert(plan.rest >= 1000);
    if (segment % 5 >= 2) { assert.equal(plan.destination, origin); }
    origin = plan.destination;
  }
  assert.equal(companionTravelPlan(0, 54, 0).destination, -54);
  assert.equal(companionTravelPlan(0, 54, -54).destination, 54);
  assert.equal(companionTravelPlan(0, 54, 54).destination, -54);
  for (const segment of [0, 1, 2]) {
    const narrow = companionTravelPlan(segment, 0, 0);
    assert.equal(narrow.movement, 'run-in-place'); assert.equal(narrow.destination, 0);
  }
});

test('travel easing is monotonic, bounded and soft at both ends without losing the captured origin', () => {
  for (const [origin, destination] of [[-32, 54], [54, -54], [3.25, 3.25]]) {
    const frames = companionTravelFrames(origin, destination, COMPANION_ANIMATION_SAMPLES);
    const positions = frames.map(frame => numbers(frame)[0]);
    close(positions[0], origin); close(positions.at(-1)!, destination);
    positions.forEach(value => assert(value >= Math.min(origin, destination) && value <= Math.max(origin, destination)));
    const deltas = positions.slice(1).map((value, index) => Math.abs(value - positions[index]));
    if (origin !== destination) {
      assert(deltas[0] < Math.max(...deltas) / 10 && deltas.at(-1)! < Math.max(...deltas) / 10);
    } else { assert(deltas.every(value => value === 0)); }
  }
});
