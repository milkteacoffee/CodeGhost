import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_EMBEDDED_BROWSER_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local', 'embedded-browser-20261103', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实 React 桌面组件、合成原生 IPC；不等同于真实 EXE/系统 DPI', checks: [], screenshots: [], errors: [], external: [] };
let server, browser, page;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
const fixture = operation => page.evaluate(operation);
const button = name => page.getByRole('button', { name, exact: true });
const tabs = () => page.getByRole('tablist', { name: '网页标签页', exact: true }).getByRole('tab');
const waitForTabs = count => page.waitForFunction(count => document.querySelectorAll('.browser-tab [role="tab"]').length === count, count);
const currentPage = () => fixture(() => window.__embeddedBrowserFixture.state);
const waitForUrl = url => page.waitForFunction(url => {
  const current = window.__embeddedBrowserFixture.state;
  return current.url === url && current.phase === 'ready' && document.querySelector('#website-address').value === url;
}, url);
const shortcut = (owner, action) => page.evaluate(({ owner, action }) =>
  window.__embeddedBrowserFixture.shortcut(owner, action), { owner, action });
const dragTab = async (from, to) => {
  const a = await tabs().nth(from).boundingBox();
  const b = await tabs().nth(to).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 4, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
};
const switchSession = async sessionId => {
  await page.evaluate(sessionId => window.__embeddedBrowserFixture.change({ sessionId }), sessionId);
  await page.waitForFunction(sessionId => window.__embeddedBrowserFixture.sessionId === sessionId, sessionId);
};
const operate = (args, sessionId = 'session-a', actor = '') => page.evaluate(({ args, sessionId, actor }) =>
  window.__embeddedBrowserFixture.operateWebView(args, sessionId, undefined, actor), { args, sessionId, actor });
const denied = async (args = { action: 'observe' }, sessionId, actor) => {
  const count = await fixture(() => window.__embeddedBrowserFixture.visuals.length);
  const response = await operate(args, sessionId, actor);
  assert.equal(response.success, false);
  assert.equal(response.images, undefined);
  assert.equal(await fixture(() => window.__embeddedBrowserFixture.visuals.length), count);
};
const pictured = async args => {
  const result = await operate(args);
  assert.equal(result.success, true, result.error);
  assert.equal(result.images.length, 1);
  assert.match(result.images[0], /^data:image\/png;base64,iVBORw0KGgo/);
  const frame = await fixture(() => window.__embeddedBrowserFixture.visuals.at(-1));
  const snapshot = await fixture(() => {
    const f = window.__embeddedBrowserFixture;
    return f.tabs.get(f.visuals.at(-1).owner)?.state;
  });
  assert.match(frame.owner, /^agent-/);
  assert.equal(snapshot.visible, false, '工具不抢占当前用户页');
  assert.equal(frame.owner, snapshot.owner);
  assert.equal(frame.url, snapshot.url);
  assert.equal(frame.action, args.action === 'scroll' ? 'scroll' : 'observe');
  assert.equal(frame.direction, args.direction);
  return { url: frame.url, tabId: result.result.frames[0].tabId, diagnostics: result.result.frames[0].diagnostics };
};
const actCount = action => fixture(() => window.__embeddedBrowserFixture.calls).then(calls => calls.filter(call => call.action === action).length);
const visible = async expected => page.waitForFunction(expected => window.__embeddedBrowserFixture.state.visible === expected, expected);
const waitForLayout = () => page.waitForFunction(() => {
  const f = window.__embeddedBrowserFixture;
  const bounds = f.appliedLayout?.bounds;
  const rect = document.querySelector('.browser-viewport').getBoundingClientRect();
  return f.state.visible && f.appliedLayout?.owner === f.state.owner && bounds &&
    ['x', 'y', 'width', 'height'].every(key => Math.abs(bounds[key] - rect[key] * devicePixelRatio) <= 1);
}, null, { timeout: 5000 });
const open = async address => { await page.getByLabel('网站地址', { exact: true }).fill(address); await button('打开').click(); };
const capture = async name => {
  await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur());
  await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png');
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    plugins: [react()], appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/embedded-browser.browser.tsx')],
      include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/api/event', '@tauri-apps/plugin-http',
        '@radix-ui/react-popover', '@tauri-apps/plugin-dialog', 'lucide-react', 'react-markdown', 'react-resizable-panels', 'remark-gfm'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null } });
  server.middlewares.use('/embedded-browser-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/embedded-browser-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><style>html,body,#root{height:100%;margin:0}.fixture-title{height:40px;display:flex;align-items:center;padding:0 18px;border-bottom:1px solid var(--hairline);font-size:13px}.fixture-workbench{display:flex;flex:1;min-height:0}.fixture-chat{flex:1;padding:36px}.fixture-chat h1{font-size:22px}.fixture-chat p{font-size:14px;color:var(--ink-2);line-height:1.8}.fixture-note{max-width:500px;margin-top:50px}.fixture-right{display:flex;flex-direction:column;min-height:0;border-left:1px solid var(--hairline)}.fixture-mask{position:fixed;inset:0;z-index:99;display:grid;place-items:center;background:#0006}.fixture-dialog{background:var(--surface-1);color:var(--ink);padding:24px;border:1px solid var(--hairline);max-width:480px}</style><script type="module" src="/src/__tests__/embedded-browser.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) { return route.continue(); }
    report.external.push(route.request().url()); return route.abort();
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/embedded-browser-preview');
  await check('初始不联网，工作区文件和网页预览标签可键盘切换', async () => {
    await page.getByRole('tab', { name: '工作区文件', exact: true }).waitFor();
    assert.equal(await actCount('navigate'), 0);
    await page.getByRole('tab', { name: '工作区文件', exact: true }).focus(); await page.keyboard.press('ArrowRight');
    await page.getByText('网页与本地预览', { exact: true }).waitFor(); assert.equal(await page.getByRole('tab', { name: '网页预览', exact: true }).getAttribute('aria-selected'), 'true'); assert.equal(await actCount('navigate'), 0);
    await page.keyboard.press('ArrowLeft'); assert.equal(await page.getByRole('tab', { name: '工作区文件', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('End'); assert.equal(await page.getByRole('tab', { name: '网页预览', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Home'); assert.equal(await page.getByRole('tab', { name: '工作区文件', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowRight'); assert.equal(await page.getByRole('tab', { name: '网页预览', exact: true }).getAttribute('aria-selected'), 'true');
    await page.getByRole('tab', { name: '网页预览', exact: true }).focus();
    await capture('browser-empty-1440-dark');
  });
  await check('非法地址本地拒绝，域名与 localhost 正确规范化', async () => {
    for (const url of ['javascript:alert(1)', 'file:///C:/secret', 'https://user:pass@example.com', 'http://tauri.localhost']) {
      await open(url); await page.getByRole('alert').waitFor(); assert.equal(await actCount('navigate'), 0);
    }
    await open('localhost:3000'); await page.getByText('网页已加载', { exact: true }).waitFor(); await visible(true);
    assert.equal((await fixture(() => window.__embeddedBrowserFixture.state)).url, 'http://localhost:3000/');
    await open('example.com'); await page.getByText('网页已加载', { exact: true }).waitFor();
  });
  await check('前进后退、刷新、停止和系统浏览器补充入口可操作', async () => {
    await button('网页后退').click(); await page.waitForFunction(() => window.__embeddedBrowserFixture.state.url === 'http://localhost:3000/');
    await button('网页前进').click(); await page.waitForFunction(() => window.__embeddedBrowserFixture.state.url === 'https://example.com/');
    await button('刷新网页').click(); await page.getByText('网页已加载', { exact: true }).waitFor();
    await button('用系统浏览器打开网页').click(); assert.equal(await actCount('external'), 1);
    await fixture(() => { window.__embeddedBrowserFixture.complete = false; });
    await open('localhost:3000/slow'); await button('停止加载网页').click(); await page.getByText('已停止加载', { exact: true }).waitFor();
    await fixture(() => { window.__embeddedBrowserFixture.complete = true; }); await button('刷新网页').click();
    await page.getByText('网页已加载', { exact: true }).waitFor();
  });
  await check('地址编辑不被轮询覆盖，Esc 恢复当前真实地址', async () => {
    const address = page.getByLabel('网站地址', { exact: true }); await address.fill('unfinished.example');
    await page.waitForTimeout(650); assert.equal(await address.inputValue(), 'unfinished.example');
    await page.keyboard.press('Escape'); assert.equal(await address.inputValue(), 'http://localhost:3000/slow');
  });
  await check('标签独立保留地址和历史，快捷键不影响对话区，原生快捷键只作用于前台网页', async () => {
    const before = await currentPage();
    const navigationCount = await actCount('navigate');
    await button('打开设置确认').focus();
    await page.keyboard.press('Control+t');
    assert.equal(await tabs().count(), 1);
    await page.locator('#website-address').focus();
    await page.keyboard.press('Control+t'); await waitForTabs(2);
    await visible(false);
    assert.equal(await page.locator('#website-address').inputValue(), '');
    await open('second.example.com'); await waitForUrl('https://second.example.com/');
    const second = await currentPage();
    assert.notEqual(second.owner, before.owner);
    assert.equal(await button('网页后退').isDisabled(), true);
    await shortcut(before.owner, 'close');
    assert.equal(await tabs().count(), 2);
    await shortcut(second.owner, 'address');
    await page.waitForFunction(() => document.activeElement?.id === 'website-address');
    await page.keyboard.press('Control+Tab'); await waitForUrl(before.url);
    assert.equal((await currentPage()).owner, before.owner);
    assert.equal(await button('网页后退').isEnabled(), true);
    await page.locator('#website-address').focus();
    await page.keyboard.press('Control+Shift+Tab'); await waitForUrl(second.url);
    await tabs().nth(1).focus(); await page.keyboard.press('Control+l');
    await page.waitForFunction(() => document.activeElement?.id === 'website-address');
    await page.keyboard.press('Control+w'); await waitForTabs(1); await waitForUrl(before.url);
    assert.equal(await actCount('navigate'), navigationCount + 1);
    assert.equal(await fixture(() => window.__embeddedBrowserFixture.tabs.size), 1);
  });
  await check('拖曳排序、固定、取消固定和中键关闭都保留独立导航状态', async () => {
    const original = await currentPage();
    await button('新建标签页').click(); await open('second.example.com'); await waitForUrl('https://second.example.com/');
    await button('固定标签页').click(); await button('取消固定标签页').waitFor();
    await tabs().first().focus(); await page.keyboard.press('Control+w');
    assert.equal(await tabs().count(), 2);
    await button('新建标签页').click(); await open('third.example.com'); await waitForUrl('https://third.example.com/');
    await dragTab(2, 1);
    await tabs().nth(0).click(); await waitForUrl('https://second.example.com/');
    await button('取消固定标签页').click();
    await tabs().nth(1).click(); await waitForUrl('https://third.example.com/');
    await capture('browser-tabs-reordered');
    await tabs().nth(0).click({ button: 'middle' }); await waitForTabs(2);
    await waitForUrl('https://third.example.com/');
    await tabs().first().focus(); await page.keyboard.press('Delete');
    await waitForTabs(1); await waitForUrl(original.url);
    assert.equal((await currentPage()).owner, original.owner);
  });
  await check('空白标签达到上限时新建入口与快捷键一致，关闭后还原原页', async () => {
    const original = await currentPage();
    const count = await actCount('navigate');
    await tabs().first().focus();
    for (let i = 2; i <= 12; i++) {
      await page.keyboard.press('Control+t');
      await waitForTabs(i);
    }
    assert.equal(await button('新建标签页').isDisabled(), true);
    await page.keyboard.press('Control+t');
    assert.equal(await tabs().count(), 12);
    await capture('browser-tabs-cap');
    const picker = page.getByRole('combobox', { name: '所有网页标签页' });
    await picker.click();
    const options = page.getByRole('option');
    assert.equal(await options.count(), 12);
    await options.first().click(); await waitForUrl(original.url);
    await picker.click(); await options.last().click();
    await page.waitForFunction(() => document.querySelector('#website-address').value === '');
    for (let i = 11; i > 0; i--) {
      await tabs().last().focus(); await page.keyboard.press('Control+w');
      await waitForTabs(i);
    }
    await waitForUrl(original.url);
    assert.equal(await picker.count(), 0);
    assert.equal(await button('新建标签页').isEnabled(), true);
    assert.equal(await actCount('navigate'), count);
  });
  await check('切工作区标签、收起、设置和菜单时隐藏网页，恢复后保留网页历史', async () => {
    const count = await actCount('navigate');
    await page.getByRole('tab', { name: '工作区文件', exact: true }).click(); await visible(false);
    await page.getByRole('tab', { name: '网页预览', exact: true }).click(); await visible(true);
    await page.getByRole('tab', { name: '工作区文件', exact: true }).click(); await visible(false);
    await page.getByRole('tab', { name: '网页预览', exact: true }).click(); await visible(true);
    await fixture(() => window.__embeddedBrowserFixture.change({ active: false })); await visible(false);
    await fixture(() => window.__embeddedBrowserFixture.change({ active: true })); await visible(true);
    await button('打开设置确认').click(); await page.getByRole('dialog').waitFor(); await visible(false); await capture('settings-above-browser');
    await button('关闭确认窗口').click(); await visible(true);
    await fixture(() => window.__embeddedBrowserFixture.change({ menu: true })); await visible(false);
    await fixture(() => window.__embeddedBrowserFixture.change({ menu: false })); await visible(true);
    assert.equal(await actCount('navigate'), count);
  });
  await check('最小化后最大化，布局短暂失败仍恢复原网页和标签操作', async () => {
    const original = await currentPage();
    await button('新建标签页').click(); await open('background.example.org'); await waitForUrl('https://background.example.org/');
    const background = await currentPage();
    await tabs().first().click(); await waitForUrl(original.url);
    const start = await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.alerts = [];
      f.observer = new MutationObserver(() => {
        const alert = document.querySelector('.embedded-browser [role=alert]');
        if (alert) f.alerts.push(alert.textContent);
      });
      f.observer.observe(document.querySelector('.embedded-browser'), { childList: true, subtree: true });
      f.failLayouts.hidden = 3;
      f.setMinimized(true);
      return f.calls.length;
    });
    await page.setViewportSize({ width: 1, height: 1 });
    await visible(false);
    assert.equal(await fixture(() => window.__embeddedBrowserFixture.failLayouts.hidden), 0);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.failLayouts.visible = 2;
      f.setMinimized(false);
    });
    await waitForLayout();
    assert.equal(await fixture(() => window.__embeddedBrowserFixture.failLayouts.visible), 0);
    assert.deepEqual(await currentPage(), original);
    await page.setViewportSize({ width: 1440, height: 48 });
    await visible(false);
    await fixture(() => {
      window.__embeddedBrowserFixture.failLayouts.visible = 1;
      document.getElementById('app').style.zoom = '1.25';
    });
    await page.setViewportSize({ width: 1440, height: 960 });
    await waitForLayout();
    assert.equal(await fixture(() => window.__embeddedBrowserFixture.failLayouts.visible), 0);
    assert.deepEqual(await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.observer.disconnect();
      return f.alerts;
    }), []);
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await button('网页后退').isEnabled(), true);
    await tabs().last().click(); await waitForUrl(background.url);
    assert.deepEqual(await currentPage(), background);
    await tabs().first().click(); await waitForUrl(original.url);
    assert.deepEqual(await currentPage(), original);
    const calls = await page.evaluate(start => window.__embeddedBrowserFixture.calls.slice(start), start);
    assert.ok(calls.every(call => call.action === 'layout' && [original.owner, background.owner].includes(call.owner)));
    await capture('browser-restored-125-percent');
    await fixture(() => { document.getElementById('app').style.zoom = ''; });
    await tabs().last().click({ button: 'middle' }); await waitForTabs(1);
    await waitForLayout();
  });
  await check('持续布局失败显示自动恢复提示，布局成功后自行清除且不重开网页', async () => {
    const original = await currentPage();
    const start = await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.failLayouts.visible = Infinity;
      return f.calls.length;
    });
    const alert = page.getByRole('alert');
    await alert.waitFor({ timeout: 5000 });
    assert.equal(await alert.textContent(), '网页暂时无法显示，正在自动恢复。');
    const failures = await page.evaluate(start => window.__embeddedBrowserFixture.calls.slice(start)
      .filter(call => call.action === 'layout' && call.visible).length, start);
    assert.ok(failures >= 3);
    await fixture(() => { window.__embeddedBrowserFixture.failLayouts.visible = 0; });
    await alert.waitFor({ state: 'detached', timeout: 5000 });
    await waitForLayout();
    assert.deepEqual(await currentPage(), original);
    const calls = await page.evaluate(start => window.__embeddedBrowserFixture.calls.slice(start), start);
    assert.ok(calls.every(call => call.action === 'layout' && call.owner === original.owner));
  });
  await check('窗口和侧栏尺寸同步，桌面主题与缩放下控件不溢出', async () => {
    for (const [viewport, width, theme] of [[{ width: 1280, height: 800 }, 320, 'dark'], [{ width: 1920, height: 1080 }, 520, 'light'], [{ width: 1024, height: 720 }, 260, 'light']]) {
      await page.setViewportSize(viewport);
      await page.evaluate(({ width, theme }) => { window.__embeddedBrowserFixture.change({ width }); document.getElementById('app').dataset.theme = theme; }, { width, theme });
      await visible(true); await page.waitForTimeout(150);
      const bounds = await fixture(() => window.__embeddedBrowserFixture.calls.filter(call => call.action === 'layout' && call.visible).at(-1).bounds);
      assert.ok(bounds.width > 80 && bounds.height > 60); assert.ok(bounds.x + bounds.width <= viewport.width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await capture('browser-' + viewport.width + '-' + theme);
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await fixture(() => window.__embeddedBrowserFixture.change({ width: 420 }));
    await page.evaluate(() => { document.getElementById('app').style.zoom = '1.25'; });
    await visible(true); await capture('browser-1440-css-125-percent');
    await page.evaluate(() => { document.getElementById('app').style.zoom = ''; });
  });
  await check('网站标题按文本呈现，安全通知和新窗口需用户再次确认', async () => {
    await fixture(() => Object.assign(window.__embeddedBrowserFixture.state, { title: '<img src=x onerror=alert(1)>', notice: '网站请求打开新窗口，已拦截', popupUrl: 'https://example.net/' }));
    await page.getByText('<img src=x onerror=alert(1)>', { exact: true }).waitFor();
    const before = await currentPage();
    const count = await actCount('navigate'); await button('在新标签页打开').click();
    await waitForTabs(2); await waitForUrl('https://example.net/');
    assert.equal(await actCount('navigate'), count + 1);
    assert.notEqual((await currentPage()).owner, before.owner);
    await tabs().first().click(); await waitForUrl(before.url);
    assert.equal((await currentPage()).owner, before.owner);
    await fixture(() => Object.assign(window.__embeddedBrowserFixture.state, { title: 'localhost:3000', notice: null, popupUrl: null }));
    await tabs().last().click({ button: 'middle' }); await waitForTabs(1);
  });
  await check('视觉检索默认关闭，仅限用户开启的当前对话，不采集本地网页', async () => {
    await switchSession('session-a');
    assert.equal(await button('视觉检索').getAttribute('aria-pressed'), 'false');
    await denied();
    const count = await actCount('navigate');
    await denied({ action: 'navigate', url: 'https://example.org/' });
    await button('视觉检索').click();
    assert.equal(await button('停止视觉检索').getAttribute('aria-pressed'), 'true');
    await denied({ action: 'observe' }, 'session-b');
    await denied({ action: 'navigate', url: 'http://localhost:3000/' });
    assert.equal(await actCount('navigate'), count);
    await open('localhost:3000/local-preview');
    await page.getByText('网页已加载', { exact: true }).waitFor();
    await denied();
    assert.equal(await fixture(() => window.__embeddedBrowserFixture.visuals.length), 0);
  });
  await check('本地页面另行授权，仅允许副本访问已选服务，关闭后拒绝旧标签', async () => {
    const original = await currentPage();
    await button('本地验收').click(); await button('停止验收').waitFor();
    await denied({ action: 'navigate', url: 'http://localhost:3001/' });
    await denied({ action: 'navigate', url: 'http://127.0.0.1:3000/' });
    await denied({ action: 'navigate', url: original.url }, 'session-a', 'child');
    const local = await pictured({ action: 'navigate', url: original.url });
    assert.equal(local.url, original.url);
    assert.deepEqual(local.diagnostics, { viewportWidth: 420, viewportHeight: 700, brokenImages: 1, overflowX: false });
    assert.equal((await currentPage()).owner, original.owner);
    await waitForTabs(2);
    await button('停止验收').click();
    await waitForTabs(1);
    await denied({ action: 'navigate', url: original.url });
    await denied({ action: 'observe', tabId: local.tabId });
  });
  await check('工具后台导航、观察、必应搜索、双向翻页和返回，用户前台标签不变', async () => {
    const original = await currentPage();
    const url = 'https://example.org/articles/first?section=2';
    const first = await pictured({ action: 'navigate', url });
    assert.equal(first.url, url);
    await waitForTabs(2);
    assert.equal((await pictured({ action: 'observe' })).url, url);
    const query = '界面设计 & C++';
    const searchUrl = new URL((await pictured({ action: 'search', query, tabId: first.tabId })).url);
    assert.equal(searchUrl.origin + searchUrl.pathname, 'https://www.bing.com/search');
    assert.equal(searchUrl.searchParams.get('q'), query);
    await denied({ action: 'scroll', direction: 'right' });
    for (const direction of ['down', 'up']) assert.equal((await pictured({ action: 'scroll', direction })).url, searchUrl.href);
    assert.equal((await pictured({ action: 'back' })).url, url);
    assert.equal((await currentPage()).owner, original.owner);
    await waitForUrl(original.url);
    await denied({ action: 'observe', tabId: original.owner });
    await tabs().last().click(); await waitForUrl(url);
    assert.equal(await button('刷新网页').isDisabled(), true);
    assert.equal(await button('固定标签页').count(), 0);
    await open('private.example.org');
    await waitForTabs(3); await waitForUrl('https://private.example.org/');
    const personal = await currentPage();
    assert.doesNotMatch(personal.owner, /^agent-/);
    await denied({ action: 'observe', tabId: personal.owner });
    await button('关闭网页并清除浏览会话').click(); await waitForTabs(2);
    await waitForUrl(url);
    await tabs().first().click(); await waitForUrl(original.url);
    await capture('browser-vision-enabled');
  });
  await check('子任务同时读取独立网页，前台页不变，拒绝跨任务观察和关闭', async () => {
    const original = await currentPage();
    const actors = ['child-a', 'child-b'];
    const results = await Promise.all(actors.map(actor =>
      operate({ action: 'navigate', url: 'https://' + actor + '.example.org/' }, 'session-a', actor)));
    const ids = results.map(result => {
      assert.equal(result.success, true, result.error);
      return result.result.frames[0].tabId;
    });
    assert.notEqual(ids[0], ids[1]);
    await waitForTabs(4);
    await denied({ action: 'observe', tabId: ids[1] }, 'session-a', actors[0]);
    await denied({ action: 'close', tabId: ids[0] }, 'session-a', actors[1]);
    await denied({ action: 'observe', tabId: ids[0] });
    for (const [index, actor] of actors.entries()) {
      assert.equal((await operate({ action: 'close', tabId: ids[index] }, 'session-a', actor)).success, true);
    }
    await waitForTabs(2);
    assert.equal((await currentPage()).owner, original.owner);
  });
  await check('并发对比三个页面，来源、截图和独立标签有序对应，关闭单页即停止读取', async () => {
    const original = await currentPage();
    const urls = ['https://one.example.com/', 'https://two.example.com/', 'https://three.example.com/'];
    await fixture(() => { window.__embeddedBrowserFixture.holdFrame = true; });
    const pending = operate({ action: 'compare', urls });
    await page.waitForFunction(() => {
      const f = window.__embeddedBrowserFixture;
      return f.releaseFrame && f.visuals.filter(frame => frame.url.endsWith('.example.com/')).length === 3;
    });
    await waitForTabs(5);
    assert.equal((await currentPage()).owner, original.owner);
    await page.locator('.browser-tab[data-agent="true"][data-working="true"]').first().waitFor();
    await page.setViewportSize({ width: 1024, height: 720 });
    await fixture(() => window.__embeddedBrowserFixture.change({ width: 260 }));
    await page.waitForFunction(() => document.querySelector('.fixture-right').clientWidth <= 260);
    assert.equal(await fixture(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await fixture(() => Array.from(document.querySelectorAll('.browser-tools, .browser-access, .browser-tab-row'))
      .some(node => node.scrollWidth > node.clientWidth + 1)), false);
    await capture('browser-compare-narrow');
    await fixture(() => window.__embeddedBrowserFixture.releaseFrame());
    const result = await pending;
    assert.equal(result.success, true, result.error);
    assert.equal(result.images.length, urls.length);
    const syntheticImages = await page.evaluate(urls => urls.map(url => window.__embeddedBrowserFixture.images.get(url)), urls);
    assert.equal(new Set(syntheticImages).size, urls.length);
    assert.deepEqual(result.images, syntheticImages);
    const frames = result.result.frames;
    assert.deepEqual(frames.map(frame => frame.host), urls.map(url => new URL(url).host));
    assert.equal(new Set(frames.map(frame => frame.tabId)).size, urls.length);
    await page.setViewportSize({ width: 1440, height: 960 });
    await fixture(() => window.__embeddedBrowserFixture.change({ width: 420 }));
    await tabs().last().click(); await waitForUrl(urls.at(-1));
    await button('关闭网页并清除浏览会话').click(); await waitForTabs(4);
    await tabs().first().click(); await waitForUrl(original.url);
    await denied({ action: 'observe', tabId: frames.at(-1).tabId });
    assert.equal((await pictured({ action: 'observe', tabId: frames[0].tabId })).url, urls[0]);
  });
  await check('对比过程中关闭一个标签，只保留未关闭页面及其原始序号', async () => {
    const urls = ['https://first.example.net/', 'https://second.example.net/'];
    await fixture(() => { window.__embeddedBrowserFixture.holdFrame = true; });
    const pending = operate({ action: 'compare', urls });
    await page.waitForFunction(urls => {
      const f = window.__embeddedBrowserFixture;
      return f.releaseFrame && urls.every(url => f.visuals.some(frame => frame.url === url));
    }, urls);
    await button('关闭标签页 first.example.net').click();
    await fixture(() => window.__embeddedBrowserFixture.releaseFrame());
    const response = await pending;
    assert.equal(response.success, true, response.error);
    assert.equal(response.result.complete, false);
    assert.deepEqual(response.result.errors.map(error => error.index), [1]);
    assert.deepEqual(response.result.frames.map(frame => frame.index), [2]);
    assert.deepEqual(response.images, [await fixture(() => window.__embeddedBrowserFixture.images.get('https://second.example.net/'))]);
  });
  await check('停止授权丢弃在途截图，再次开启不会接收上次截图', async () => {
    await fixture(() => { window.__embeddedBrowserFixture.holdFrame = true; });
    const pending = operate({ action: 'observe' });
    await page.waitForFunction(() => !!window.__embeddedBrowserFixture.releaseFrame);
    await button('停止视觉检索').click();
    await denied();
    await button('视觉检索').click();
    await fixture(() => window.__embeddedBrowserFixture.releaseFrame());
    const response = await pending;
    assert.equal(response.success, false);
    assert.equal(response.images, undefined);
    await waitForTabs(1); await denied();
    await pictured({ action: 'navigate', url: 'https://example.org/' });
  });
  await check('切换会话、切出网页标签、收起面板时撤销授权，临时弹窗遮挡时停止采集', async () => {
    await button('打开设置确认').click(); await visible(false); await denied();
    await button('关闭确认窗口').click(); await visible(true);
    await switchSession('session-b');
    await denied(); await denied({ action: 'observe' }, 'session-b');
    await switchSession('session-a'); await denied();
    await button('视觉检索').click(); await pictured({ action: 'navigate', url: 'https://example.org/' });
    await page.getByRole('tab', { name: '工作区文件' }).click(); await visible(false); await denied();
    await page.getByRole('tab', { name: '网页预览' }).click(); await visible(true); await denied();
    await button('视觉检索').click(); await pictured({ action: 'navigate', url: 'https://example.org/' });
    await fixture(() => window.__embeddedBrowserFixture.change({ active: false })); await visible(false); await denied();
    await fixture(() => window.__embeddedBrowserFixture.change({ active: true })); await visible(true); await denied();
    await button('视觉检索').click(); await pictured({ action: 'navigate', url: 'https://example.org/' });
    await tabs().last().click(); await waitForUrl('https://example.org/');
    await button('关闭网页并清除浏览会话').click(); await waitForTabs(1);
    await button('关闭网页并清除浏览会话').click();
    await page.getByText('网页与本地预览', { exact: true }).waitFor();
    await denied({ action: 'navigate', url: 'https://example.org/' });
    assert.equal(await button('视觉检索').getAttribute('aria-pressed'), 'false');
  });
  await check('网页文档已显示时慢资源不会触发整页停止，仍可手动停止或刷新', async () => {
    await fixture(() => { Object.assign(window.__embeddedBrowserFixture, { fastTimeout: true, complete: false, documentReady: true }); });
    await open('localhost:3000/slow-resource');
    await page.getByText('网页已显示，部分资源仍在加载…', { exact: true }).waitFor();
    const before = await actCount('stop'); await page.waitForTimeout(350);
    assert.equal(await actCount('stop'), before);
    assert.equal(await page.getByRole('alert').count(), 0);
    await button('停止加载网页').click(); await page.getByText('已停止加载', { exact: true }).waitFor();
    await fixture(() => { Object.assign(window.__embeddedBrowserFixture, { fastTimeout: false, complete: true, documentReady: false }); });
    await button('刷新网页').click(); await page.getByText('网页已加载', { exact: true }).waitFor();
  });
  await check('最小化期间不因过期计时器停止加载，恢复后同步已完成的原网页', async () => {
    const before = await actCount('stop');
    await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.fastTimeout = true;
      f.complete = false;
      f.setMinimized(true);
    });
    await open('localhost:3000/restore-loading');
    await page.getByRole('button', { name: '停止加载网页' }).waitFor();
    await page.waitForTimeout(200);
    await fixture(() => {
      const f = window.__embeddedBrowserFixture;
      f.fastTimeout = false;
      f.complete = true;
      f.setMinimized(false);
    });
    await waitForUrl('http://localhost:3000/restore-loading');
    assert.equal(await actCount('stop'), before);
    assert.equal(await page.getByRole('alert').count(), 0);
  });
  await check('原生请求失败可重试且不暴露底层错误，加载超时自动停止', async () => {
    await fixture(() => { window.__embeddedBrowserFixture.failNext = 'navigate'; window.__embeddedBrowserFixture.failLayouts.hidden = 1; }); await open('localhost:3000/fail');
    await page.getByRole('alert').filter({ hasText: '操作失败' }).waitFor(); assert.equal((await page.textContent('body')).includes('/private/no-leak'), false);
    await fixture(() => { window.__embeddedBrowserFixture.fastTimeout = true; window.__embeddedBrowserFixture.complete = false; });
    await open('localhost:3000/timeout'); await page.getByRole('alert').filter({ hasText: '超过 30 秒' }).waitFor();
    await fixture(() => { window.__embeddedBrowserFixture.fastTimeout = false; window.__embeddedBrowserFixture.complete = true; });
  });
  await check('关闭清除会话，重开更换身份，卸载发送原生关闭', async () => {
    const previous = (await fixture(() => window.__embeddedBrowserFixture.state)).owner;
    await button('关闭网页并清除浏览会话').click(); await page.getByText('网页与本地预览', { exact: true }).waitFor();
    await open('example.org'); await page.getByText('网页已加载', { exact: true }).waitFor();
    assert.notEqual((await fixture(() => window.__embeddedBrowserFixture.state)).owner, previous);
    const before = await actCount('close'); await fixture(() => { window.__embeddedBrowserFixture.failNext = 'close'; window.__embeddedBrowserFixture.change({ mounted: false }); });
    await page.waitForFunction(before => window.__embeddedBrowserFixture.calls.filter(call => call.action === 'close').length > before, before);
  });
  await check('非桌面环境明确不可用，不使用被网站拦截的 iframe 充数', async () => {
    await page.evaluate(() => { window.isTauri = false; window.__embeddedBrowserFixture.change({ mounted: true }); });
    await page.getByRole('tab', { name: '网页预览', exact: true }).click();
    await page.getByText('内置浏览器仅在 Windows 桌面版可用。', { exact: true }).waitFor();
    await page.getByLabel('网站地址', { exact: true }).fill('example.com'); assert.equal(await button('打开').isDisabled(), true);
    assert.equal(await page.locator('iframe').count(), 0);
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'implemented';
} catch (error) {
  report.status = 'partial'; report.failure = String(error?.stack ?? error);
  if (page) { await capture('failure').catch(() => undefined); }
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) { await browser.close(); } if (server) { await server.close(); }
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
