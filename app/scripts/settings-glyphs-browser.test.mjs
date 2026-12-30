import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
const output = path.join(env.repositoryRoot, '.dgb-local', 'settings-glyphs', String(Date.now()));
await mkdir(output, { recursive: true });
const report = { scope: '桌面 Chrome 工作台，合成 IPC，禁止外部请求', checks: [], errors: [], external: [] };
let server, browser, page;

async function capture(name) {
  await page.mouse.move(1, 1);
  await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
}

async function verifyPanel(name, tab) {
  // 让换页、切换强调色引起的 CSS 过渡结束，再测量最终色值。
  await capture(name);
  const details = await page.locator('.settings-workspace').evaluate(root => {
    const panel = root.querySelector('#settings-panel');
    const tabs = [...root.querySelectorAll('.settings-tabs [role=tab]')];
    const groups = [...panel.querySelectorAll('.settings-disclosure-trigger')];
    const rows = [...panel.querySelectorAll('.cg-setting-row')];
    const missing = [], colors = new Set(), backgrounds = new Set();
    const inspect = (element, cls) => {
      const glyph = element.querySelector(':scope > .' + cls + '[aria-hidden="true"] > svg');
      if (!glyph || !glyph.childElementCount) {
        missing.push(element.textContent.slice(0, 40)); return;
      }
      if (!element.getClientRects().length) return;
      const style = getComputedStyle(glyph);
      if (style.visibility !== 'visible' || style.opacity === '0' || glyph.getBoundingClientRect().width < 12) {
        missing.push(element.textContent.slice(0, 40));
      }
      colors.add(style.color);
      if (cls === 'settings-nav-icon' && element.getAttribute('aria-selected') !== 'true') {
        backgrounds.add(getComputedStyle(glyph.parentElement).backgroundColor);
      }
    };
    for (const item of tabs) inspect(item, 'settings-nav-icon');
    for (const item of [...groups, ...rows]) inspect(item, 'cg-setting-glyph');
    return {
      selected: tabs.filter(item => item.getAttribute('aria-selected') === 'true').map(item => item.dataset.section),
      tabs: tabs.length, colors: [...colors], backgrounds: [...backgrounds], missing,
      groups: groups.map(group => group.textContent), rows: rows.length,
      overflow: [root, panel, root.querySelector('.settings-tabs')].some(item => item.scrollWidth > item.clientWidth + 1),
    };
  });
  report.checks.push({ name, ...details });
  assert.deepEqual(details.selected, [tab], name);
  assert.ok(details.tabs > 10, name);
  assert.deepEqual(details.missing, [], name);
  assert.equal(details.colors.length, 1, name);
  assert.equal(details.backgrounds.length, 1, name);
  assert.notEqual(details.backgrounds[0], 'rgba(0, 0, 0, 0)', name);
  assert.equal(details.overflow, false, name);
  if (tab === 'appearance') {
    assert.equal(details.groups.length, 4);
    assert.ok(details.rows > 0);
  } else assert.ok(details.groups.length >= 2, name);
}

async function verifyWindow(width, height, theme) {
  const tag = width + '-' + theme;
  console.log('检查设置图标与键盘', tag);
  await page.setViewportSize({ width, height });
  await page.evaluate(mode => window.__interaction.dispatch({ type: 'SET', payload: {
    themeMode: mode, reviewCollapsed: true, modalSettings: true, settingsInitialTab: 'appearance',
  } }), theme === 'light' ? 'dark' : 'light');
  const settings = page.locator('.settings-workspace');
  const appearance = page.locator('#settings-tab-appearance');
  const picker = settings.getByRole('radiogroup', { name: '界面模式' });
  await picker.waitFor();
  await appearance.press('ArrowUp');
  await page.locator('#settings-tab-general[aria-selected=true]:focus').waitFor();
  await page.keyboard.press('ArrowDown');
  await page.locator('#settings-tab-appearance[aria-selected=true]:focus').waitFor();
  await picker.waitFor();
  assert.equal(await picker.getByRole('radio').count(), 4);
  const previews = await picker.locator('.appearance-theme-preview').evaluateAll(items => items.map(item => {
    const rect = item.getBoundingClientRect();
    return { top: rect.top, visible: rect.width > 50 && rect.height > 25 && !!item.querySelector('svg') };
  }));
  assert.equal(previews.length, 4);
  assert.ok(previews.every(item => item.visible && item.top === previews[0].top));
  await picker.locator('input:checked').press(theme === 'light' ? 'ArrowLeft' : 'ArrowRight');
  await page.locator('#app[data-theme="' + theme + '"]').waitFor();
  assert.equal(await picker.locator('input:checked').inputValue(), theme);
  await verifyPanel('appearance-' + tag, 'appearance');
  const first = settings.locator('.settings-disclosure-trigger').first();
  await first.press('Enter');
  await settings.getByRole('button', { name: '魅紫' }).waitFor();
  const nav = settings.locator('.settings-nav-icon svg').first();
  const before = await nav.evaluate(el => getComputedStyle(el).color);
  await settings.getByRole('button', { name: '魅紫' }).click();
  await page.waitForFunction(color => getComputedStyle(document.querySelector('.settings-nav-icon svg')).color !== color, before);
  await verifyPanel('accent-' + tag, 'appearance');
  await settings.getByRole('button', { name: '幽蓝' }).click();
  await first.press('Space');
  assert.equal(await first.getAttribute('aria-expanded'), 'false');
  await page.locator('#settings-tab-agent').press('Enter');
  const memory = settings.getByRole('group', { name: '记忆范围' });
  await memory.waitFor();
  await verifyPanel('memory-' + tag, 'agent');
  await memory.locator('[aria-pressed=true]').press('ArrowRight');
  await settings.getByRole('region', { name: '当前项目记忆列表' }).waitFor();
  await verifyPanel('project-memory-' + tag, 'agent');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  const tools = page.getByRole('button', { name: '项目搜索与组件', exact: true });
  await tools.press('Enter');
  const panel = page.getByRole('dialog', { name: '当前项目工具' });
  await panel.locator('input[type=search]:focus').waitFor();
  assert.equal(await panel.getByRole('searchbox', { name: '搜索当前项目' }).inputValue(), '');
  assert.equal(await panel.getByRole('group', { name: '项目搜索类型' }).getByRole('button').count(), 3);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await capture('project-tools-' + tag);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
}

try {
  server = await createServer({
    root: env.appRoot, configFile: false, envDir: false, appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    plugins: [react(), tailwindcss()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  });
  server.middlewares.use('/settings-glyphs', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/settings-glyphs', '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
        '<script type="module">import "/src/__tests__/interaction-performance.browser.tsx"; import "/src/globals.css";</script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/settings-glyphs?fixture=workbench', { timeout: 120000 });
  await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
  for (const [width, height] of [[1280, 800], [1600, 1000]]) {
    for (const theme of ['dark', 'light']) await verifyWindow(width, height, theme);
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error); process.exitCode = 1;
  console.error(error);
  if (page && !page.isClosed()) await capture('failure');
} finally {
  await browser?.close(); await server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(report.status, output);
}
