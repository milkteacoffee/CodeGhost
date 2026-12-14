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
const output = path.resolve(process.env.CODEGHOST_COMPANION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'companion-actions-20261110', 'browser-' + Date.now()));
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
  const actions = panel.locator('.companion-heading-actions');
  const menu = panel.getByRole('button', { name: '精灵操作菜单', exact: true });
  const button = name => panel.getByRole('button', { name, exact: true });
  const assertActions = async expected => {
    const actual = await actions.locator('button:visible').evaluateAll(elements => elements.map(element => ({
      label: element.textContent.trim(), icon: element.querySelector('use')?.getAttribute('href'),
      drawn: element.querySelector('svg')?.getBBox().width > 0,
    })));
    assert.deepEqual(actual.map(item => item.label), expected);
    assert.equal(new Set(actual.map(item => item.icon)).size, actual.length);
    assert.ok(actual.every(item => item.drawn));
  };
  await panel.locator('.companion-art').first().waitFor();
  await check('打开菜单直接看见功能文字，同屏图形不重复且实际可绘制', async () => {
    assert.equal(await actions.isVisible(), false);
    await menu.click();
    await assertActions(['放到桌面', '拖动位置', '窗口浮动', '档案换装', '收起']);
    assert.equal(await button('放到桌面').locator('use').getAttribute('href'), '#i-desktop');
    assert.equal(await button('浮动编码精灵').locator('use').getAttribute('href'), '#i-window-float');
    await panel.screenshot({ path: path.join(output, 'actions-docked.png') });
  });
  await check('桌面打开失败明确提示，重试只调用原有桌面动作并清除错误', async () => {
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__petActions = [];
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'desktop_companion_action') {
          window.__petActions.push(args.action);
          if (window.__petActions.length === 1) throw new Error('synthetic desktop failure');
          return null;
        }
        return original(command, args);
      };
    });
    await button('放到桌面').click();
    await panel.getByRole('alert').filter({ hasText: '桌面精灵未能打开，请重试。' }).waitFor();
    await button('放到桌面').click();
    assert.equal(await panel.getByRole('alert').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__petActions), ['open', 'open']);
  });
  await check('浮动切换为明确的停靠图形与文字，贴边隐藏恢复可用', async () => {
    await button('浮动编码精灵').click();
    await assertActions(['放到桌面', '拖动位置', '停靠右栏', '贴边隐藏', '档案换装', '收起']);
    assert.equal(await button('停靠回右栏').locator('use').getAttribute('href'), '#i-panel-right');
    await button('半隐藏编码精灵').click();
    await page.getByRole('button', { name: '恢复浮动编码精灵', exact: true }).click();
    await panel.waitFor();
    await button('停靠回右栏').click();
    await assertActions(['放到桌面', '拖动位置', '窗口浮动', '档案换装', '收起']);
  });
  await check('拖动文字仍是可拖手柄，方向键及Shift微调、取消保持可用', async () => {
    const handle = button('移动编码精灵');
    await handle.focus(); await handle.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.coding-companion').classList.contains('floating'));
    const before = await panel.boundingBox();
    await handle.press('Shift+ArrowDown');
    const after = await panel.boundingBox();
    assert.equal(Math.round(after.y - before.y), 32);
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x - 50, box.y + 40, { steps: 4 });
    await page.mouse.up();
    assert.equal(await panel.evaluate(element => element.classList.contains('dragging')), false);
    await handle.dispatchEvent('pointercancel', { pointerId: 1 });
    await handle.dispatchEvent('lostpointercapture', { pointerId: 1 });
    const movedBox = await handle.boundingBox();
    await page.mouse.move(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
    await page.mouse.down(); await page.mouse.move(300, 200, { steps: 4 }); await page.mouse.up();
    await button('半隐藏编码精灵').click();
    assert.equal(await page.locator('.companion-edge-tab.edge-left').count(), 1);
    await page.getByRole('button', { name: '恢复浮动编码精灵', exact: true }).click();
    await handle.press('Escape');
    await menu.click();
    await button('停靠回右栏').click();
  });
  await check('档案入口可读，收起仅保留名字状态和展开，展开恢复完整操作', async () => {
    await actions.locator('.companion-profile-button').click();
    assert.equal(await actions.locator('.companion-profile-button').getAttribute('aria-expanded'), 'true');
    await panel.getByLabel('陪伴档案', { exact: true }).waitFor();
    await actions.locator('.companion-profile-button').click();
    await button('收起编码精灵').click();
    await assertActions(['展开']);
    assert.equal(await panel.locator('.companion-brand').isVisible(), true);
    await panel.screenshot({ path: path.join(output, 'actions-compact.png') });
    await button('展开编码精灵').press('Enter');
    await assertActions(['放到桌面', '拖动位置', '窗口浮动', '档案换装', '收起']);
  });
  await check('桌面尺寸、合理右栏宽度、深浅主题和CSS缩放下文字完整且按钮不重叠', async () => {
    for (const viewport of [{ width: 1440, height: 960 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const theme of ['light', 'dark']) for (const zoom of [1, 1.25, 1.5]) {
        await panel.evaluate((element, options) => {
          element.parentElement.style.width = '260px';
          document.querySelector('#app').dataset.theme = options.theme;
          document.body.style.zoom = String(options.zoom);
        }, { theme, zoom });
        assert.equal(await panel.evaluate(element => getComputedStyle(element).getPropertyValue('--surface-1').trim()),
          theme === 'light' ? '#ffffff' : '#202227');
        const layout = await panel.evaluate(element => {
          const heading = element.querySelector('.companion-heading').getBoundingClientRect();
          const buttons = [...element.querySelectorAll('.companion-heading-actions button')].filter(button => button.checkVisibility());
          const menu = element.querySelector('.companion-menu-toggle').getBoundingClientRect();
          const rects = buttons.map(button => {
            const rect = button.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(button.querySelector('span'));
            const text = range.getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
              clipped: text.left < rect.left || text.right > rect.right,
              menuOverlap: menu.left < rect.right && menu.right > rect.left && menu.top < rect.bottom && menu.bottom > rect.top };
          });
          return { fits: rects.every(rect => rect.left >= heading.left - 1 && rect.right <= heading.right + 1 && !rect.clipped && !rect.menuOverlap),
            overlap: rects.some((rect, index) => rects.slice(index + 1).some(other => rect.left < other.right && rect.right > other.left && rect.top < other.bottom && rect.bottom > other.top)) };
        });
        assert.deepEqual(layout, { fits: true, overlap: false }, JSON.stringify({ viewport, theme, zoom }));
      }
    }
    await page.evaluate(() => {
      document.body.style.zoom = '1';
      document.querySelector('#app').dataset.theme = 'light';
    });
    await panel.screenshot({ path: path.join(output, 'actions-desktop-1280-light.png') });
    await page.evaluate(() => { document.querySelector('#app').dataset.theme = 'dark'; });
    await panel.screenshot({ path: path.join(output, 'actions-desktop-1280-dark.png') });
  });
  await check('纯浏览器不展示无效桌面入口，键盘菜单和展开仍可达', async () => {
    await page.evaluate(() => { window.isTauri = false; });
    await page.getByRole('button', { name: '切换项目身份', exact: true }).click();
    await assertActions(['拖动位置', '窗口浮动', '档案换装', '收起']);
    await menu.press('Escape');
    assert.equal(await actions.isVisible(), false);
    await menu.press('Enter');
    assert.equal(await actions.isVisible(), true);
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
