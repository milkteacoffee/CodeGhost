import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';
import { addCompanionProject, addCompanionWork, companionAccessory, companionCharacter, companionGrowth, companionProjectSignature, companionWorking, COMPANION_ACCESSORIES, COMPANION_CHARACTERS, readCompanionAppearance, saveCompanionAppearance } from '../data/companionAppearance';

let text: string | null = null;
const storage = { getItem: () => text, setItem: (_key: string, value: string) => { text = value; } };
const initial = readCompanionAppearance(storage);
assert.equal(initial.character, 'codeghost-brand');
assert.equal(initial.workMs, 0);
for (const invalid of ['null', 'false', '[]', '{', '5', '{"version":9,"character":"moon"}']) {
  text = invalid;
  assert.deepEqual(readCompanionAppearance(storage), initial);
}
const denied = { getItem: (): string => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
assert.deepEqual(readCompanionAppearance(denied), initial);
assert.equal(saveCompanionAppearance(denied, initial), false);
assert.equal(companionCharacter('alien'), 'codeghost-brand');
assert.equal(companionAccessory('unknown'), 'none');
for (const id of COMPANION_CHARACTERS) assert.equal(companionCharacter(id.id), id.id);
for (const item of COMPANION_ACCESSORIES) assert.equal(companionAccessory(item.id), item.id);
for (const value of [-1, 0, NaN, Infinity, 45001]) assert.equal(addCompanionWork(initial, value), initial);
assert.equal(addCompanionWork(initial, 45000).workMs, 45000);
assert.equal(addCompanionWork({ ...initial, workMs: 315360000000 }, 30000).workMs, 315360000000);
text = JSON.stringify({ version: 1, character: 'moon', accessory: 'scarf', workMs: -30, projects: ['bad', 'a'.repeat(64), 'a'.repeat(64), 3] });
const migrated = readCompanionAppearance(storage);
assert.equal(migrated.character, 'moon');
assert.equal(migrated.accessory, 'scarf');
assert.equal(migrated.workMs, 0);
assert.equal(migrated.projects.length, 1);
for (const workMs of ['bad', null, 1e20]) {
  text = JSON.stringify({ workMs, projects: {} });
  assert.equal(readCompanionAppearance(storage).workMs, typeof workMs === 'number' ? 315360000000 : 0);
}
text = JSON.stringify({ projects: Array.from({ length: 520 }, (_, index) => index.toString(16).padStart(64, '0')) });
assert.equal(readCompanionAppearance(storage).projects.length, 512);
assert.equal(addCompanionProject(initial, 'bad'), initial);
assert.equal(addCompanionProject(migrated, 'a'.repeat(64)), migrated);
assert.equal(addCompanionProject(readCompanionAppearance(storage), 'f'.repeat(64)).projects.length, 512);
const signature = await companionProjectSignature(' D:/Work/Project/ ');
assert.match(signature, /^[a-f0-9]{64}$/);
assert.equal(signature, await companionProjectSignature('d:' + String.fromCharCode(92) + 'work' + String.fromCharCode(92) + 'project'));
assert.equal(await companionProjectSignature(' '), '');
const project = addCompanionProject(initial, signature);
assert.equal(project.projects.length, 1);
assert.equal(saveCompanionAppearance(storage, project), true);
assert.deepEqual(readCompanionAppearance(storage), project);
assert(!text!.includes('Project'));
for (const phase of COMPANION_PREVIEW_PHASES) assert.equal(companionWorking(phase), ['thinking', 'reading', 'coding', 'running', 'verifying', 'responding'].includes(phase));
for (const [minutes, stage] of [[0, 0], [29, 0], [30, 1], [179, 1], [180, 2], [599, 2], [600, 3]]) {
  assert.equal(companionGrowth({ ...initial, workMs: minutes * 60000 }, 0).stage, stage);
}
assert.equal(companionGrowth({ ...project, workMs: 18 * 60000 }, 1).stage, 1);
const silhouettes = new Set<string>();
for (const character of COMPANION_CHARACTERS) {
  for (const accessory of COMPANION_ACCESSORIES) {
    for (const phase of COMPANION_PREVIEW_PHASES) {
      for (const motion of [true, false]) {
        const markup = renderToStaticMarkup(createElement(CodeGhostSprite, { phase, motion, character: character.id, accessory: accessory.id, growth: 3 }));
        assert(markup.includes('data-character="' + character.id + '"'));
        assert(markup.includes('data-accessory="' + accessory.id + '"'));
        for (const prop of ['ghost-book', 'ghost-crank', 'ghost-inspector', 'ghost-delivery', 'ghost-repair', 'ghost-hand-left', 'ghost-hand-right']) assert(markup.includes(prop), prop);
        assert(!markup.includes('<image') && !markup.includes('<foreignObject'));
        silhouettes.add(markup.match(/class="ghost-silhouette" d="([^"]+)/)![1]);
      }
    }
  }
}
assert.equal(silhouettes.size, 3, '三种独立轮廓，不是只改颜色');
for (const growth of [-1, 0, 1, 2, 3, Infinity, NaN]) {
  const markup = renderToStaticMarkup(createElement(CodeGhostSprite, { phase: 'done', growth, reaction: 'celebrate' }));
  assert(markup.includes('data-growth="' + Math.max(0, Math.min(3, Math.trunc(growth) || 0)) + '"'));
}
console.log('精灵外观与成长：存储容错、项目去重、有效计时、成长边界及三角色全阶段渲染通过');
