import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodeGhostSprite } from '../components/CodeGhostSprite';
import { COMPANION_PREVIEW_PHASES } from '../data/companion';

for (const phase of COMPANION_PREVIEW_PHASES) {
  for (const motion of [true, false]) {
    const svg = renderToStaticMarkup(createElement(CodeGhostSprite, { phase, motion }));
    assert(svg.includes('data-depth="2.5d"') && svg.includes('ghost-shell-depth') && svg.includes('ghost-visor-depth'));
    assert(svg.includes(`data-motion="${motion ? 'on' : 'off'}"`));
    assert(!svg.includes('<image') && !svg.includes('<foreignObject'), '可离线且无需位图或插件');
  }
}
const pair = renderToStaticMarkup(createElement('div', null, createElement(CodeGhostSprite, { phase: 'idle' }), createElement(CodeGhostSprite, { phase: 'done', reaction: 'highFive' })));
const ids = [...pair.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
assert.equal(new Set(ids).size, ids.length, '多个角色实例的渐变定义不冲突');
const character = readFileSync('src/components/CompanionCharacter.tsx', 'utf8')
  + readFileSync('src/components/useCompanionRotation.ts', 'utf8');
assert(character.includes('cancelAnimationFrame') && character.includes('reducedMotion.matches') && character.includes("pointerType === 'touch'"), '指针视差限帧、节能且触摸不追踪');
const css = readFileSync('src/components/codeghost-sprite.css', 'utf8');
assert(css.includes('.ghost-perspective') && css.includes('prefers-reduced-motion') && css.includes('[data-motion="off"] .ghost-perspective'), '关闭动画及减少动态效果均约束立体视差');
console.log('2.5D精灵：全部预览阶段、动画开关、多实例渐变和视差边界测试通过');
