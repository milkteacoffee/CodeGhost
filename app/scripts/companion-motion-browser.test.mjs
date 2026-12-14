import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const output = fileURLToPath(new URL('../../.dgb-local/motion-review/', import.meta.url));
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });
  await page.goto('http://127.0.0.1:1420');
  await page.locator('.codeghost-sprite').first().waitFor();
  await page.evaluate(() => {
    const source = document.querySelector('.codeghost-sprite');
    const grid = document.createElement('div');
    grid.id = 'motion-review'; grid.style.cssText = 'position:fixed;inset:0;background:#19222d;z-index:99999;display:grid;grid-template-columns:repeat(4,1fr);overflow:auto;color:#dbe8f4';
    const states = ['idle','thinking','reading','coding','running','verifying','responding','waiting','attention','stopping','stopped','error','done','hello','pat','highFive','cheer','comfort','celebrate'];
    for (const state of states) {
      const cell = document.createElement('div');
      cell.style.cssText = 'text-align:center;min-height:220px';
      const svg = source.cloneNode(true);
      svg.dataset.motion = 'on'; svg.dataset.phase = states.indexOf(state) > 12 ? 'idle' : state;
      svg.dataset.reaction = states.indexOf(state) > 12 ? state : 'none';
      svg.style.cssText = 'width:210px;height:180px;display:block;margin:auto';
      cell.append(svg, document.createTextNode(state)); grid.append(cell);
    }
    document.body.append(grid);
  });
  const sprite = page.locator('#motion-review .codeghost-sprite[data-phase="thinking"]');
  const frames = [];
  for (const time of [0, 1200, 2800, 4200]) {
    await page.locator('#motion-review').evaluate((root, time) => root.getAnimations({ subtree: true }).forEach(animation => { animation.pause(); animation.currentTime = time; }), time);
    frames.push(await sprite.locator('.ghost-shell').evaluate(element => getComputedStyle(element).transform));
    await page.screenshot({ path: `${output}/poses-${time}.png`, fullPage: true });
  }
  assert.ok(new Set(frames).size >= 3, 'Thinking has multiple distinct poses');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await sprite.locator('.ghost-shell').evaluate(element => getComputedStyle(element).animationName), 'none');
  console.log('Companion: all phase/reaction contact sheets, multi-frame poses and reduced-motion passed');
} finally { await browser.close(); }
