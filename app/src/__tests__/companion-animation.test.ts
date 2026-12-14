import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { companionAnimation, companionRoamBounds, COMPANION_ANIMATION_SAMPLES, type CompanionReaction } from '../lib/companionAnimation';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';
import { COMPANION_CHARACTERS } from '../data/companionAppearance';
import { CodeGhostSprite } from '../components/CodeGhostSprite';

test('all work states, reactions and locomotion use 144 finite ordered samples and reusable sequences', () => {
  const reactions: CompanionReaction[] = ['none', 'hello', 'pat', 'cheer', 'highFive', 'comfort', 'celebrate'];
  for (const phase of COMPANION_PREVIEW_PHASES) {
    for (const reaction of reactions) {
      for (const locomotion of ['none', 'walk', 'run', 'run-in-place', 'jump', 'stretch', 'climb', 'cling', 'perch'] as const) {
        const sequence = companionAnimation(phase, reaction, locomotion);
        assert.equal(companionAnimation(phase, reaction, locomotion), sequence);
        assert.equal(Object.keys(sequence.frames).length, 7);
        assert.equal(sequence.iterations, reaction === 'none' ? Infinity : 1);
        for (const frames of Object.values(sequence.frames)) {
          assert.equal(frames.length, COMPANION_ANIMATION_SAMPLES);
          assert.equal(frames[0].offset, 0);
          assert.equal(frames.at(-1)?.offset, 1);
          assert(frames.every((frame, index) => !/NaN|Infinity/.test(String(frame.transform)) && (index === 0 || Number(frame.offset) > Number(frames[index - 1].offset))));
        }
      }
    }
  }
});

test('thinking, typing, jumping and running are distinct full-body motions with bounded amplitude', () => {
  const thinking = companionAnimation('thinking', 'none', 'none');
  const typing = companionAnimation('coding', 'none', 'none');
  const joy = companionAnimation('done', 'celebrate', 'none');
  const run = companionAnimation('idle', 'none', 'run');
  assert.notDeepEqual(thinking.frames['hand-right'], typing.frames['hand-right']);
  assert.notDeepEqual(run.frames['foot-left'], thinking.frames['foot-left']);
  assert.equal(joy.duration, 2800);
  assert.equal(run.duration, 800);
  const verticals = joy.frames.body.map(frame => Number(String(frame.transform).match(/, (-?[\d.]+)px/)?.[1]));
  assert(Math.min(...verticals) < -29 && Math.min(...verticals) >= -30);
  const arms = run.frames['hand-left'].map(frame => Number(String(frame.transform).match(/rotate\((-?[\d.]+)deg/)?.[1]));
  assert(Math.max(...arms) > 44 && Math.min(...arms) < -44);
});

test('roaming uses only measured free space and rejects invalid geometry', () => {
  assert.equal(companionRoamBounds(300, 180), 54);
  assert.equal(companionRoamBounds(1000, 180), 56);
  assert.equal(companionRoamBounds(160, 180), 0);
  assert.equal(companionRoamBounds(NaN, 180), 0);
  assert.equal(companionRoamBounds(300, Infinity), 0);
});

test('all three characters retain layered volume, clothes and feet for walking without external assets', () => {
  for (const character of COMPANION_CHARACTERS) {
    const svg = renderToStaticMarkup(createElement(CodeGhostSprite, { phase: 'idle', character: character.id, accessory: 'scarf', growth: 3, locomotion: 'run' }));
    for (const term of ['data-animation-samples="144"', 'data-locomotion="run"', 'ghost-foot-left', 'ghost-foot-right', 'ghost-volume-slice', 'ghost-accessory-scarf', 'ghost-growth-crown']) { assert(svg.includes(term), term); }
    assert(!svg.includes('<image') && !svg.includes('<foreignObject'));
  }
});
