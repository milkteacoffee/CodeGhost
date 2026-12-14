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
const output = path.resolve(process.env.CODEGHOST_COMPANION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local/companion-climbing-20261110/browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], external: [], scope: '真实React/SVG/Web Animations，合成任务/原生IPC；无模型调用，不等于准确EXE验收' };
let server, browser, context, page;
const check = async (name, callback) => { console.log('CHECK ' + name); await callback(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, cacheDir: path.join(output, 'vite-cache'), plugins: [react()], appType: 'custom',
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/companion-exploration.browser.tsx')], include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/api/event'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/climbing-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/climbing-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/companion-exploration.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, timeout: 30000 });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (report.external.push(route.request().url()), route.abort()));
  await context.addInitScript(interactionBackendFixture);
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/climbing-preview');
  const explorer = page.locator('.companion-explorer');
  const unfocus = async () => { await page.evaluate(() => document.activeElement?.blur()); await page.mouse.move(700, 80); };
  const restart = async () => { await page.getByLabel('窗口探索', { exact: true }).uncheck(); await page.getByLabel('窗口探索', { exact: true }).check(); await unfocus(); await explorer.waitFor(); };
  const segment = async movement => {
    await page.waitForFunction(value => {
      const element = document.querySelector('.companion-explorer');
      return element?.dataset.locomotion === value && element.getAnimations().some(animation => animation.playState === 'running');
    }, movement);
  };
  const finish = async () => { await explorer.evaluate(element => { const animation = element.getAnimations().find(item => item.playState === 'running'); if (!animation) throw new Error('没有可结束的位移动画'); animation.finish(); }); };
  await check('独立浮层沿侧边攀爬、抓握并在输入框上沿实质趴伏', async () => {
    await unfocus(); await segment('walk'); await finish(); await segment('climb');
    await finish(); await page.waitForFunction(() => document.querySelector('.companion-explorer')?.dataset.locomotion === 'cling');
    await segment('walk'); await finish(); await segment('walk'); await finish();
    await page.waitForFunction(() => document.querySelector('.companion-explorer')?.dataset.locomotion === 'perch');
    const geometry = await explorer.evaluate(element => {
      const rect = element.getBoundingClientRect(), composer = document.querySelector('.composer-box').getBoundingClientRect();
      const body = element.querySelector('.ghost-body'), animation = body.getAnimations()[0];
      animation.pause(); animation.currentTime = 1000;
      return { x: rect.x, y: rect.y, composerTop: composer.top, transform: getComputedStyle(body).transform, samples: animation.effect.getKeyframes().length, pointerEvents: getComputedStyle(element).pointerEvents };
    });
    assert.equal(geometry.y, geometry.composerTop - 82); assert.equal(geometry.samples, 144); assert.equal(geometry.pointerEvents, 'none');
    report.perch = geometry; await page.screenshot({ path: path.join(output, 'composer-perch.png') });
    const textHit = await page.getByLabel('任务输入', { exact: true }).evaluate(input => { const rect = input.getBoundingClientRect(); const hit = document.elementFromPoint(rect.x + 4, rect.y + 4); return { hit: hit === input, target: hit?.outerHTML.slice(0, 240), rect: rect.toJSON() }; });
    report.textHit = textHit; assert.equal(textHit.hit, true);
    await page.getByLabel('任务输入', { exact: true }).focus();
    await page.waitForFunction(() => document.querySelector('.companion-explorer').dataset.paused === 'true');
    assert.equal(await explorer.getAttribute('data-locomotion'), 'perch'); await unfocus();
  });
  await check('输入框和发送按钮仍命中，输入聚焦/鼠标靠近暂停且离开恢复', async () => {
    await restart(); await segment('walk');
    const box = await explorer.boundingBox(); await page.mouse.move(box.x + 60, box.y + 50);
    await page.waitForFunction(() => document.querySelector('.companion-explorer').dataset.paused === 'true');
    assert.equal(await explorer.evaluate(element => element.getAnimations()[0].playState), 'paused');
    await page.mouse.move(700, 80); await segment('walk');
    await page.getByLabel('任务输入', { exact: true }).fill('独立输入内容');
    await page.waitForFunction(() => document.querySelector('.companion-explorer').dataset.paused === 'true');
    assert.equal(await page.getByLabel('任务输入', { exact: true }).inputValue(), '独立输入内容');
    const hit = await page.getByLabel('发送任务', { exact: true }).evaluate(button => { const rect = button.getBoundingClientRect(); return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button; });
    assert.equal(hit, true); await unfocus(); await segment('walk');
    await explorer.getByRole('button').focus();
    await page.waitForFunction(() => document.querySelector('.companion-explorer').dataset.paused === 'true'); await unfocus();
  });
  await check('布局重算、窗口缩小保护、任务开始与减少动态效果返回原位', async () => {
    await page.getByLabel('改变布局').check(); await unfocus(); await segment('walk');
    await page.getByLabel('任务阶段').selectOption('coding'); await explorer.waitFor({ state: 'detached' });
    await page.getByLabel('任务阶段').selectOption('idle'); await explorer.waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' }); await explorer.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'no-preference' }); await explorer.waitFor();
    await page.setViewportSize({ width: 580, height: 600 }); await explorer.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1440, height: 1000 }); await explorer.waitFor(); await restart();
    await page.getByLabel('动画', { exact: true }).uncheck(); await explorer.waitFor({ state: 'detached' });
    await page.getByLabel('动画', { exact: true }).check(); await explorer.waitFor();
  });
  await check('Escape关闭、隐藏恢复及卸载取消动画，无残留窗口浮层', async () => {
    await page.keyboard.press('Escape'); await explorer.waitFor({ state: 'detached' }); assert.equal(await page.getByLabel('窗口探索', { exact: true }).isChecked(), false);
    await restart();
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await explorer.waitFor({ state: 'detached' });
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
    await explorer.waitFor();
    await page.getByLabel('挂载', { exact: true }).uncheck(); await explorer.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.getAnimations().filter(item => item.effect?.target?.closest('.companion-explorer')).length), 0);
    await page.getByLabel('挂载', { exact: true }).check(); await explorer.waitFor();
  });
  await check('三角色攀爬、抓握、趴伏深浅主题144采样姿态', async () => {
    await page.getByLabel('窗口探索', { exact: true }).uncheck();
    for (const theme of ['dark', 'light']) {
      await page.locator('#app').evaluate((element, value) => element.dataset.theme = value, theme);
      for (const pose of ['climb', 'cling', 'perch']) {
        await page.getByLabel('姿态', { exact: true }).selectOption(pose);
        await page.locator('#pose-sheet').evaluate(sheet => { for (const item of sheet.querySelectorAll('.ghost-body, .ghost-hand, .ghost-foot')) for (const animation of item.getAnimations()) { animation.pause(); animation.currentTime = 850; } });
        await page.locator('#pose-sheet').screenshot({ path: path.join(output, theme + '-' + pose + '.png') });
      }
    }
  });
  await check('真实菜单默认关闭，显式开启持久保存，菜单/档案暂停且Escape关闭', async () => {
    await page.getByLabel('真实平台').check(); await unfocus(); assert.equal(await explorer.count(), 0);
    await page.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await page.getByRole('button', { name: '开启窗口探索', exact: true }).click();
    await page.keyboard.press('Escape'); await unfocus(); await explorer.waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.v1')).exploring), true);
    await page.getByRole('button', { name: '精灵操作菜单', exact: true }).click(); await explorer.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape'); await unfocus(); await explorer.waitFor();
    await page.keyboard.press('Escape'); await explorer.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.v1')).exploring), false);
  });
  await check('缺少动画API或失去原位几何时静态降级，不残留透明遮挡', async () => {
    await page.getByLabel('真实平台').uncheck();
    await page.getByLabel('窗口探索', { exact: true }).uncheck();
    await page.evaluate(() => { window.__savedAnimate = Element.prototype.animate; Element.prototype.animate = undefined; });
    await page.getByLabel('窗口探索', { exact: true }).check(); assert.equal(await explorer.count(), 0);
    assert.equal(await page.locator('#dock .companion-character').count(), 1);
    await page.evaluate(() => { Element.prototype.animate = window.__savedAnimate; }); await restart();
    await page.locator('.companion-exploration-home').evaluate(element => element.style.width = '0px');
    await explorer.waitFor({ state: 'detached' });
    await page.locator('.companion-exploration-home').evaluate(element => element.style.width = ''); await restart();
  });
  report.status = 'passed'; assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
} catch (error) {
  report.status = 'failed'; report.failure = error.stack ?? String(error); process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  if (page) { const coverage = await page.coverage.stopJSCoverage().catch(() => []); await writeFile(path.join(output, 'browser-v8.json'), JSON.stringify(coverage)); }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close(); console.log(JSON.stringify({ ...report, output }));
}
