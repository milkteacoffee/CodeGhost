import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { clampCompanionView, companionProjection, COMPANION_DRAG_THRESHOLD, COMPANION_PITCH_LIMIT,
  COMPANION_YAW_LIMIT, DEFAULT_COMPANION_VIEW, dragCompanionView } from '../lib/companionRotation';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { COMPANION_CHARACTERS, COMPANION_ACCESSORIES } from '../data/companionAppearance';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';

test('有限视角正常值、极限与非有限输入均有界，不修改传入角度', () => {
  assert.equal(COMPANION_DRAG_THRESHOLD, 5);
  assert.deepEqual(clampCompanionView(DEFAULT_COMPANION_VIEW), DEFAULT_COMPANION_VIEW);
  for (const direction of [-1, 1]) {
    assert.deepEqual(clampCompanionView({ yaw: direction * 100000, pitch: direction * 100000 }),
      { yaw: direction * COMPANION_YAW_LIMIT, pitch: direction * COMPANION_PITCH_LIMIT });
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.deepEqual(clampCompanionView({ yaw: value, pitch: value }), { yaw: 0, pitch: 0 });
  }
  const origin = { yaw: 10, pitch: 4 };
  assert.deepEqual(dragCompanionView(origin, 10, -10), { yaw: 13.6, pitch: 6.800000000000001 });
  assert.deepEqual(origin, { yaw: 10, pitch: 4 });
  assert.deepEqual(dragCompanionView(origin, 1000, 1000), { yaw: 32, pitch: -14 });
  assert.deepEqual(dragCompanionView(origin, -1000, -1000), { yaw: -32, pitch: 14 });
});

test('体积截面、脸部、前景和光照各自投影，正反角度对称且非法输入不进入CSS', () => {
  const neutral = companionProjection({ yaw: 0, pitch: 0 });
  assert.equal(neutral['--ghost-volume-x'], '0px');
  assert.equal(neutral['--ghost-face-y'], '0px');
  const left = companionProjection({ yaw: -32, pitch: -14 });
  const right = companionProjection({ yaw: 32, pitch: 14 });
  assert.equal(right['--ghost-tilt-y'], '32deg');
  assert.equal(right['--ghost-tilt-x'], '14deg');
  for (const key of Object.keys(right).filter(key => !key.includes('tilt'))) {
    assert.equal(parseFloat(left[key]), -parseFloat(right[key]));
  }
  assert(parseFloat(right['--ghost-volume-x']) < 0);
  assert(parseFloat(right['--ghost-face-x']) > 0);
  assert(Math.abs(parseFloat(right['--ghost-volume-x'])) > Math.abs(parseFloat(right['--ghost-front-x'])));
  assert(!JSON.stringify(companionProjection({ yaw: Infinity, pitch: NaN })).match(/NaN|Infinity/));
});

test('三角色和全部装扮/工作姿态保留八个同轮廓体积截面，无外部图片或3D运行库', () => {
  for (const character of COMPANION_CHARACTERS) for (const accessory of COMPANION_ACCESSORIES) {
    for (const phase of COMPANION_PREVIEW_PHASES) for (const motion of [true, false]) {
      const markup = renderToStaticMarkup(createElement(CodeGhostSprite, {
        phase, character: character.id, accessory: accessory.id, motion, growth: 3,
      }));
      assert.equal([...markup.matchAll(/class="ghost-volume-slice"/g)].length, 8);
      assert(markup.includes('data-volume="layered"') && markup.includes('ghost-turn-light'));
      assert(markup.includes('ghost-hand-left') && markup.includes('ghost-hand-right'));
      assert(!/<image|<foreignObject|https?:/.test(markup));
      const silhouette = markup.match(/class="ghost-silhouette" d="([^"]+)/)![1];
      assert(markup.includes('volume-shape" d="' + silhouette));
    }
  }
});
