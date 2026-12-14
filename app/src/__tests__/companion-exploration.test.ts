import assert from 'node:assert/strict';
import test from 'node:test';
import { companionExplorationRoute, explorationTravelDuration, EXPLORER_SIZE } from '../lib/companionExploration';
import { companionAnimation } from '../lib/companionAnimation';

const home = { x: 1130, y: 700, width: 260, height: 158 };
const composer = { x: 320, y: 750, width: 700, height: 200 };
const viewport = { width: 1440, height: 1000 };

test('route visits composer ledge with prone rest, climbs side and returns home within viewport', () => {
  const route = companionExplorationRoute(viewport, home, composer);
  assert.deepEqual({ x: route.at(-1)!.x, y: route.at(-1)!.y }, { x: route[0].x, y: route[0].y });
  assert(route.some(stop => stop.rest === 'perch' && stop.hold === 12000 && stop.y === composer.y - 82));
  assert(route.some(stop => stop.movement === 'climb' && stop.y === 72 && stop.rest === 'cling'));
  for (const stop of route) {
    assert(stop.x >= 8 && stop.x + EXPLORER_SIZE.width <= viewport.width - 8);
    assert(stop.y >= 72 && stop.y + EXPLORER_SIZE.height <= viewport.height - 12);
  }
  assert(explorationTravelDuration(route[0], route[0]) >= 500);
  const distant = { ...route[1], x: route[0].x + 200 };
  assert(explorationTravelDuration(route[0], { ...distant, movement: 'run' }) < explorationTravelDuration(route[0], { ...distant, movement: 'climb' }));
});

test('invalid or unavailable composers are excluded, unsafe viewports never launch', () => {
  const noComposer = companionExplorationRoute(viewport, home);
  for (const invalid of [{ ...composer, y: 80 }, { ...composer, x: -1 }, { ...composer, width: 200 }, { ...composer, height: 0 }, { ...composer, x: NaN }, { ...composer, x: 1200 }, { ...composer, y: 1200 }]) {
    assert.deepEqual(companionExplorationRoute(viewport, home, invalid), noComposer);
  }
  for (const invalid of [{ width: 500, height: 1000 }, { width: 1440, height: 300 }, { width: Infinity, height: 1000 }]) { assert.deepEqual(companionExplorationRoute(invalid, home, composer), []); }
  assert.deepEqual(companionExplorationRoute(viewport, { ...home, width: 0 }, composer), []);
  const moved = companionExplorationRoute({ width: 800, height: 600 }, { ...home, x: -100, y: -50 }, { x: 20, y: 400, width: 500, height: 150 });
  assert(moved.every(stop => stop.x >= 8 && stop.x <= 672 && stop.y >= 72 && stop.y <= 480));
});

test('climbing, clinging and lying down are different full-body 144-sample poses', () => {
  const climb = companionAnimation('idle', 'none', 'climb');
  const cling = companionAnimation('idle', 'none', 'cling');
  const perch = companionAnimation('idle', 'none', 'perch');
  assert.notDeepEqual(climb.frames['hand-left'], cling.frames['hand-left']);
  assert.notDeepEqual(climb.frames.body, perch.frames.body);
  assert.equal(perch.duration, 4200);
  assert.equal(cling.duration, 4200);
  for (const sequence of [climb, cling, perch]) {
    assert.equal(sequence.iterations, Infinity);
    assert.equal(sequence.frames.body.length, 144);
  }
  const angles = perch.frames.body.map(frame => Number(String(frame.transform).match(/rotate\((-?[\d.]+)deg/)?.[1]));
  assert(angles.every(angle => angle >= -78.1 && angle <= -73.9));
});
