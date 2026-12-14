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
const output = path.resolve(process.env.CODEGHOST_COMPANION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'companion-rotation-20261110', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实精灵组件与SVG；任务状态/原生事件合成，不调用模型或操作项目文件', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { console.log('CHECK ' + name); await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, cacheDir: path.join(output, 'vite-cache'), configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/companion-rotation.browser.tsx')], include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/api/event'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/companion-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/companion-preview', '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/companion-rotation.browser.tsx"></script></html>')); }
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
    window.__petMessages = []; window.__petActions = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'plugin:event|emit_to') {
        window.__petMessages.push(args.payload);
        for (const item of window.__interactionBackend.handlers.values()) if (item.event === args.event) item.callback({ event: args.event, id: 1, payload: args.payload });
        return null;
      }
      if (command === 'desktop_companion_action') { window.__petActions.push(args); return null; }
      return original(command, args);
    };
  });
  page = await context.newPage();
  console.log('BROWSER ' + report.browser);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/companion-preview');
  const lab = page.locator('#rotation-lab');
  const body = lab.locator('.companion-character');
  const art = body.locator('svg');
  await body.waitFor();
  const pose = () => body.evaluate(element => ({ yaw: Number(element.dataset.viewYaw), pitch: Number(element.dataset.viewPitch) }));
  const waitPose = async (yaw, pitch) => {
    await page.waitForFunction(({ yaw, pitch }) => {
      const element = document.querySelector('#rotation-lab .companion-character');
      return Math.abs(Number(element.dataset.viewYaw) - yaw) < .01 && Math.abs(Number(element.dataset.viewPitch) - pitch) < .01;
    }, { yaw, pitch });
  };
  const beginDrag = async () => {
    const box = await body.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(point.x, point.y); await page.mouse.down(); return point;
  };
  await check('单击和空格仍摸头，轻微抖动不转向；拖动夹紧角度且不触发摸头', async () => {
    await body.click(); assert.equal(await page.locator('#pat-count').innerText(), '1');
    await body.press('Space'); assert.equal(await page.locator('#pat-count').innerText(), '2');
    let point = await beginDrag();
    await page.mouse.move(point.x + 2, point.y + 1); await page.mouse.up();
    await page.mouse.move(12, 12); await waitPose(-7, 0);
    assert.equal(await page.locator('#pat-count').innerText(), '3');
    point = await beginDrag();
    await body.dispatchEvent('pointermove', { pointerId: 55, isPrimary: false, clientX: 0, clientY: 0 });
    await body.dispatchEvent('pointerup', { pointerId: 55 });
    await page.mouse.move(point.x + 200, point.y - 90, { steps: 12 }); await page.mouse.up();
    await page.mouse.move(12, 12); await waitPose(32, 14);
    assert.equal(await page.locator('#pat-count').innerText(), '3');
    assert.equal(await body.getAttribute('data-rotating'), null);
    point = await beginDrag(); await page.mouse.move(point.x - 300, point.y + 140, { steps: 12 });
    await page.mouse.up(); await page.mouse.move(12, 12); await waitPose(-32, -14);
    assert.equal(await page.locator('#pat-count').innerText(), '3');
    assert.equal(await art.locator('.ghost-volume-slice').count(), 8);
    const layers = await art.evaluate(svg => ({ face: getComputedStyle(svg.querySelector('.ghost-face')).translate,
      slice: getComputedStyle(svg.querySelector('.ghost-volume-slice')).translate,
      world: getComputedStyle(svg.querySelector('.ghost-perspective')).transform }));
    assert.match(layers.world, /^matrix3d/); assert.notEqual(layers.face, layers.slice);
  });
  await check('按钮及方向键/Home可达；修改阶段不重置固定角度', async () => {
    await lab.getByRole('button', { name: '精灵视角回正', exact: true }).click(); await waitPose(-7, 0);
    await lab.getByRole('button', { name: '精灵向左旋转', exact: true }).click(); await waitPose(-13, 0);
    await lab.getByRole('button', { name: '精灵向右旋转', exact: true }).click(); await waitPose(-7, 0);
    await body.focus(); await body.press('ArrowRight'); await body.press('ArrowUp'); await waitPose(-1, 4);
    await body.press('Shift+ArrowRight'); await body.press('a'); await waitPose(-1, 4);
    await body.press('ArrowLeft'); await body.press('ArrowDown'); await waitPose(-7, 0);
    for (const phase of ['reading', 'coding', 'running', 'verifying', 'responding', 'attention', 'done']) {
      await page.getByLabel('实验工作阶段').selectOption(phase);
      assert.equal(await art.getAttribute('data-phase'), phase); await waitPose(-7, 0);
    }
    await body.press('Home'); await waitPose(-7, 0);
  });
  await check('Escape、取消、丢失捕获、失焦与隐藏回滚拖动；右键不开始旋转', async () => {
    const interrupted = async cancel => {
      const point = await beginDrag(); await page.mouse.move(point.x + 60, point.y + 20);
      await cancel(); await page.mouse.up(); await page.mouse.move(12, 12); await waitPose(-7, 0);
      assert.equal(await body.getAttribute('data-rotating'), null);
    };
    await interrupted(() => body.press('Escape'));
    await interrupted(() => body.dispatchEvent('pointercancel', { pointerId: 1 }));
    await interrupted(() => body.evaluate(element => element.releasePointerCapture(1)));
    await interrupted(() => body.evaluate(element => element.blur()));
    await interrupted(() => page.evaluate(() => window.dispatchEvent(new Event('blur'))));
    await interrupted(() => page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    }));
    await body.click({ button: 'right' });
    assert.equal(await body.getAttribute('data-rotating'), null);
    await page.keyboard.press('Escape');
    await body.dispatchEvent('pointerdown', { button: 0, isPrimary: false, pointerId: 99 });
    assert.equal(await body.getAttribute('data-rotating'), null);
  });
  await check('一帧合并密集指针更新；离开后恢复手动角度而非丢失用户设置', async () => {
    await body.press('ArrowRight'); await waitPose(-1, 0);
    const writes = await body.evaluate(async element => {
      let count = 0;
      const observer = new MutationObserver(records => { count += records.filter(record => record.attributeName === 'data-view-yaw').length; });
      observer.observe(element, { attributes: true, attributeFilter: ['data-view-yaw'] });
      const box = element.getBoundingClientRect();
      for (let index = 0; index < 200; index++) element.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerType: 'mouse', clientX: box.right - 4, clientY: box.top + 10,
      }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      observer.disconnect(); return count;
    });
    assert.equal(writes, 1);
    const hovered = await pose(); assert(hovered.yaw > -1 && hovered.yaw <= 3);
    const box = await body.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(12, 12); await waitPose(-1, 0);
    await body.dispatchEvent('pointermove', { pointerType: 'touch', clientX: 0, clientY: 0 }); await waitPose(-1, 0);
    await body.dispatchEvent('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 0, clientY: 0 }); await waitPose(-1, 0);
    await body.press('Home'); await waitPose(-7, 0);
  });
  await check('关闭动画/系统减少动态效果停止自动追踪，显式转向即时有效', async () => {
    await page.getByRole('button', { name: '切换实验动画', exact: true }).click();
    assert.equal(await art.getAttribute('data-motion'), 'off');
    assert.equal(await art.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await body.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: 0, clientY: 0 }); await waitPose(-7, 0);
    await lab.getByRole('button', { name: '精灵向右旋转', exact: true }).click(); await waitPose(-1, 0);
    await page.getByRole('button', { name: '切换实验动画', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await art.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await body.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: 0, clientY: 0 }); await waitPose(-1, 0);
    await body.press('ArrowRight'); await waitPose(5, 0);
    assert.match(await art.locator('.ghost-perspective').evaluate(element => getComputedStyle(element).transform), /^matrix3d/);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: '切换实验挂载', exact: true }).click();
    assert.equal(await body.count(), 0);
    await page.getByRole('button', { name: '切换实验挂载', exact: true }).click(); await waitPose(-7, 0);
  });
  await check('真实工作台三角色可旋转；桌面菜单控制视角但保留拖动移动', async () => {
    const panel = page.locator('.coding-companion');
    await panel.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await panel.locator('.companion-profile-button').click();
    for (const name of ['小幽', '月影', '芽芽']) {
      await panel.getByRole('button', { name, exact: true }).click();
      await panel.getByRole('button', { name: '精灵向右旋转', exact: true }).click();
      await panel.locator('.companion-character').focus(); await page.keyboard.press('ArrowUp');
      assert.equal(await panel.locator('.ghost-volume-slice').count() >= 8, true);
    }
    await page.getByRole('button', { name: '切换桌面预览', exact: true }).click();
    const desktop = page.locator('.desktop-pet'); const petBody = desktop.locator('.desktop-pet-body');
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    await desktop.getByRole('button', { name: '桌面精灵向左旋转', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.desktop-pet-body').dataset.viewYaw === '-13');
    await desktop.getByRole('button', { name: '桌面精灵向右旋转', exact: true }).click();
    await desktop.getByRole('button', { name: '桌面精灵视角回正', exact: true }).click();
    await petBody.press('ArrowUp');
    await page.waitForFunction(() => document.querySelector('.desktop-pet-body').dataset.viewPitch === '4');
    await petBody.press('Home');
    const box = await petBody.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__petActions.filter(item => item.action === 'drag').length), 1);
    await page.getByRole('button', { name: '切换桌面预览', exact: true }).click();
  });
  await check('三角色不同角度与工作道具在深浅桌面布局不溢出，截图留证', async () => {
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.querySelector('#app').dataset.theme = theme; }, theme);
      for (const phase of ['idle', 'coding', 'reading', 'verifying']) {
        await page.getByLabel('实验工作阶段').selectOption(phase);
        await page.locator('#rotation-sheet').screenshot({ path: path.join(output, 'rotation-' + theme + '-' + phase + '.png') });
      }
    }
    await page.setViewportSize({ width: 1100, height: 960 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, 'desktop-1100.png'), fullPage: true });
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
