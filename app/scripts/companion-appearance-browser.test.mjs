import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_COMPANION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'companion-20261109', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实精灵组件与SVG；任务状态/原生事件合成，不调用模型或操作项目文件', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { console.log('CHECK ' + name); await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, cacheDir: path.join(output, 'vite-cache'), configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/companion-appearance.browser.tsx')], include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/api/event'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/companion-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/companion-preview', '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/companion-appearance.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  console.log('READY ' + origin);
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, timeout: 30000 });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.isTauri = true;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__petMessages = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'plugin:event|emit_to') {
        window.__petMessages.push(args.payload);
        for (const item of window.__interactionBackend.handlers.values()) if (item.event === args.event) item.callback({ event: args.event, id: 1, payload: args.payload });
        return null;
      }
      if (command === 'desktop_companion_action') return null;
      return original(command, args);
    };
  });
  page = await context.newPage();
  console.log('BROWSER ' + report.browser);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/companion-preview');
  const panel = page.locator('.coding-companion');
  const art = panel.locator('.companion-character .codeghost-sprite');
  await art.waitFor();
  await check('保留经典角色；衣橱三角色可选择且轮廓不同，装扮立即生效', async () => {
    assert.equal(await art.getAttribute('data-character'), 'codeghost-brand');
    await panel.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await panel.locator('.companion-profile-button').click();
    const silhouettes = new Set();
    for (const [name, id] of [['小幽', 'codeghost-brand'], ['月影', 'moon'], ['芽芽', 'sprout']]) {
      await panel.getByRole('button', { name, exact: true }).click();
      assert.equal(await art.getAttribute('data-character'), id);
      silhouettes.add(await art.locator('.ghost-silhouette').getAttribute('d'));
    }
    assert.equal(silhouettes.size, 3);
    await panel.getByRole('button', { name: '围巾', exact: true }).click();
    assert.equal(await art.locator('.ghost-accessory-scarf').count(), 1);
    await panel.getByRole('button', { name: '眼镜', exact: true }).click();
    assert.equal(await art.locator('.ghost-accessory-glasses').count(), 1);
    await panel.getByRole('button', { name: '围巾', exact: true }).click();
    await page.screenshot({ path: path.join(output, 'wardrobe-dark.png'), fullPage: true });
  });
  await check('改名保留且重新进入后恢复选择和装扮，不改默认品牌角色', async () => {
    await panel.locator('.companion-name-field input').fill('搭档');
    await panel.getByRole('button', { name: '保存精灵名字', exact: true }).click();
    await page.reload(); await art.waitFor();
    assert.equal(await art.getAttribute('data-character'), 'sprout');
    assert.equal(await art.getAttribute('data-accessory'), 'scarf');
    assert.ok((await panel.locator('.companion-brand').innerText()).includes('搭档'));
  });
  await check('真实状态驱动翻书、敲键盘、执行机构、放大检查和交付；等待收手', async () => {
    await page.evaluate(() => window.companionFixture.begin());
    for (const [phase, prop, limb] of [['reading', '.ghost-book', '.ghost-hand-right'], ['coding', '.ghost-keyboard', '.ghost-hand-left'], ['running', '.ghost-machine', '.ghost-hand-right'], ['verifying', '.ghost-inspector', '.ghost-hand-right'], ['responding', '.ghost-delivery', '.ghost-hand-left']]) {
      await page.evaluate(phase => window.companionFixture.phase(phase), phase);
      await page.waitForFunction(phase => document.querySelector('.companion-character svg').dataset.phase === phase, phase);
      assert.notEqual(await art.locator(prop).evaluate(element => getComputedStyle(element).display), 'none');
      const transforms = [];
      for (const time of [0, 1100, 2200]) {
        transforms.push(await art.evaluate((svg, { time, limb }) => { svg.getAnimations({ subtree: true }).forEach(animation => { animation.pause(); animation.currentTime = time; }); return getComputedStyle(svg.querySelector(limb)).transform; }, { time, limb }));
      }
      if (phase !== 'responding') assert.ok(new Set(transforms).size > 1, phase + '必须有肢体动作');
    }
    await page.evaluate(() => window.companionFixture.phase('waiting'));
    assert.equal(await art.locator('.ghost-keyboard').evaluate(element => getComputedStyle(element).display), 'none');
  });
  await check('本轮成功有限庆祝，收工后交付；有指令失败的完成任务不庆祝', async () => {
    await page.evaluate(() => window.companionFixture.finish('done'));
    await page.waitForFunction(() => document.querySelector('.companion-character svg').dataset.reaction === 'celebrate');
    await page.waitForFunction(() => document.querySelector('.companion-character svg').dataset.reaction === 'none', undefined, { timeout: 8000 });
    assert.notEqual(await art.locator('.ghost-delivery').evaluate(element => getComputedStyle(element).display), 'none');
    await page.evaluate(() => { window.companionFixture.begin(); window.companionFixture.fail(); window.companionFixture.finish('done'); });
    assert.equal(await art.getAttribute('data-phase'), 'attention');
    assert.notEqual(await art.getAttribute('data-reaction'), 'celebrate');
    await page.evaluate(() => { window.companionFixture.begin(); window.companionFixture.finish('error'); });
    assert.equal(await art.getAttribute('data-phase'), 'error');
    assert.notEqual(await art.getAttribute('data-reaction'), 'celebrate');
  });
  await check('有效工作才累计；项目去重、普通聊天不加项目，休眠和等待不刷时间', async () => {
    await page.clock.install();
    await page.evaluate(() => window.companionFixture.begin());
    await page.clock.fastForward(31000);
    const first = await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.appearance.v1')));
    assert.ok(first.workMs >= 30000); assert.equal(first.projects.length, 1);
    await page.clock.fastForward(120000);
    const afterSleep = await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.appearance.v1')).workMs);
    assert.equal(afterSleep, first.workMs);
    await page.evaluate(() => window.companionFixture.phase('waiting'));
    const waiting = await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.appearance.v1')).workMs);
    await page.clock.fastForward(31000);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.appearance.v1')).workMs), waiting);
    await page.getByRole('button', { name: '切换项目身份' }).click();
    await page.evaluate(() => { window.companionFixture.finish('stopped'); window.companionFixture.begin(); });
    await page.clock.fastForward(31000);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.appearance.v1')).projects.length), 1);
    await page.clock.resume();
  });
  await check('独立桌面窗口同步所选角色与装扮，失联不伪造工作', async () => {
    await page.getByRole('button', { name: '切换桌面预览' }).click();
    await page.waitForFunction(() => document.querySelector('.desktop-pet svg')?.dataset.character === 'sprout');
    assert.equal(await page.locator('.desktop-pet svg').getAttribute('data-accessory'), 'scarf');
    await page.evaluate(() => {
      for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:state') {
        item.callback({ payload: null });
        item.callback({ payload: { name: '合成', phase: 'invalid' } });
        item.callback({ payload: { name: '合成', phase: 'waiting', motion: false, theme: 'light', character: 'unknown', accessory: 'unknown', growth: NaN, reaction: 'invalid' } });
      }
    });
    assert.equal(await page.locator('.desktop-pet svg').getAttribute('data-character'), 'codeghost-brand');
    assert.equal(await page.locator('.desktop-pet svg').getAttribute('data-motion'), 'off');
    await page.evaluate(() => {
      for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:state') item.callback({ payload: { name: '搭档', phase: 'coding', motion: true, theme: 'dark', character: 'sprout', accessory: 'scarf', growth: 3, reaction: 'highFive' } });
    });
    assert.equal(await page.locator('.desktop-pet svg').getAttribute('data-growth'), '3');
    await page.getByRole('button', { name: '切换桌面预览' }).click();
  });
  await check('减少动态效果和关闭动画约束所有肢体道具；浅色与桌面尺寸可用', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await art.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await panel.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await panel.getByRole('button', { name: '关闭精灵动画', exact: true }).click();
    assert.equal(await art.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.querySelector('#app').dataset.theme = theme; }, theme);
      assert.equal(await page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--surface-1').trim()), theme === 'light' ? '#ffffff' : '#202227');
      await page.screenshot({ path: path.join(output, 'contact-sheet-' + theme + '.png'), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, 'desktop-1280.png'), fullPage: true });
  });
  await check('本地存储失败明确提醒；损坏外观恢复默认且旧昵称不丢失', async () => {
    await page.evaluate(() => window.companionFixture.finish('stopped'));
    await panel.locator('.companion-profile-button').click();
    await page.evaluate(() => {
      window.__oldSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) { if (key.includes('companion.appearance')) throw new Error('synthetic quota'); return window.__oldSetItem.call(this, key, value); };
    });
    await panel.getByRole('button', { name: '月影', exact: true }).click();
    assert.ok((await panel.locator('.companion-error').innerText()).includes('无法保存到本机'));
    await page.evaluate(() => { Storage.prototype.setItem = window.__oldSetItem; localStorage.setItem('codeghost.companion.appearance.v1', '{'); });
    await page.reload(); await art.waitFor();
    assert.equal(await art.getAttribute('data-character'), 'codeghost-brand');
    assert.ok((await panel.locator('.companion-brand').innerText()).includes('搭档'));
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png'), fullPage: true }); throw error; }
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
}
