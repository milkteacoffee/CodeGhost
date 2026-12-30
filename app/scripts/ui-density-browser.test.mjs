import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_DENSITY_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/ui-density-20261111/browser'));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell和11类设置；桌面逻辑尺寸与125%等效像素密度；原生IPC为隔离内存夹具，不运行付费模型、外部服务或正式EXE', checks: [], errors: [], externalRequests: [], screens: [] };
let server, browser, context, page, display;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
const capture = async name => { await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screens.push(name + '.png'); };
const categories = ['general', 'models', 'usage', 'diagnostics', 'feedback', 'about', 'agent', 'language', 'mcp', 'search', 'shortcuts'];
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    cacheDir: path.join(output, 'vite-cache'), plugins: [react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } } });
  server.middlewares.use('/ui-density', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/ui-density',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.addInitScript(interactionBackendFixture);
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests.push(route.request().url()); return route.abort();
  });
  page = await context.newPage();
  display = await context.newCDPSession(page);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/ui-density');
  await page.getByRole('button', { name: '打开设置', exact: true }).waitFor();
  await check('实际会话、定时任务、历史切换不堆叠解释段落', async () => {
    for (const name of ['任务', '历史', '会话']) {
      await page.getByRole('button', { name, exact: true }).click();
      assert.ok(await page.locator('.sidebar').isVisible());
      await capture('shell-' + name);
    }
  });
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  for (const variant of [{ theme: 'dark', width: 1440, height: 960, zoom: 1 }, { theme: 'light', width: 1100, height: 800, zoom: 1 }, { theme: 'dark', width: 1152, height: 768, zoom: 1.25 }, { theme: 'dark', width: 1120, height: 720, zoom: 1 }, { theme: 'light', width: 1100, height: 596, zoom: 1.5 }]) {
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await display.send('Emulation.setDeviceMetricsOverride', { width: variant.width, height: variant.height, deviceScaleFactor: variant.zoom, mobile: false });
    await page.evaluate(({ theme }) => { window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); }, variant);
    for (const category of categories) await check('设置布局 ' + category + ' / ' + variant.theme + ' / ' + variant.width + 'x' + variant.height + ' / ' + variant.zoom, async () => {
      await page.locator('#settings-tab-' + category).click();
      await settings.locator('.settings-category-help').waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await settings.locator('.settings-page-heading > p').count(), 0);
      assert.equal(await settings.locator('.help-details[open]').count(), 0);
      const bounds = await settings.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= variant.width + 2 && bounds.y + bounds.height <= variant.height + 2, '设置窗口越界');
      assert.ok(await settings.locator('.settings-content').evaluate(element => element.scrollWidth <= element.clientWidth + 2), '设置内容横向溢出');
      assert.equal(await settings.getByRole('tab', { selected: true }).count(), 1);
      await capture('settings-' + category + '-' + variant.theme + '-' + variant.width + 'x' + variant.height + '-' + variant.zoom);
    });
  }
  await display.send('Emulation.clearDeviceMetricsOverride');
  await page.setViewportSize({ width: 1440, height: 960 });
  await check('缓存仅显示四项摘要，说明键盘展开且开关仍真实保存', async () => {
    await page.locator('#settings-tab-agent').click();
    const cache = settings.getByRole('region', { name: '文件读取缓存设置', exact: true });
    await cache.getByRole('status', { name: '缓存运行统计' }).waitFor();
    const rules = cache.locator('.help-details').filter({ hasText: '缓存统计与适用边界' });
    const content = rules.locator('.help-details-content');
    assert.equal(await content.isVisible(), false);
    await rules.locator('summary').focus(); await page.keyboard.press('Enter');
    assert.equal(await content.isVisible(), true);
    assert.match(await content.textContent(), /字符统计不是 Token/);
    await page.keyboard.press('Enter'); assert.equal(await content.isVisible(), false);
    const toggle = cache.getByRole('switch', { name: '文件读取缓存', exact: true });
    const original = await toggle.getAttribute('aria-checked');
    await toggle.click(); assert.notEqual(await toggle.getAttribute('aria-checked'), original);
    await toggle.click(); assert.equal(await toggle.getAttribute('aria-checked'), original);
    await capture('cache-compact');
  });
  await check('搜索说明按需展开，隐私摘要、检测按钮与开关直接可见', async () => {
    await page.locator('#settings-tab-search').click();
    await settings.getByText('仅向官网发送关键词和结果条数，不上传项目文件或模型密钥。', { exact: true }).waitFor();
    assert.ok(await settings.getByRole('button', { name: '检测官网服务', exact: true }).isEnabled());
    const help = settings.locator('.help-details').filter({ hasText: '搜索隐私与服务说明' });
    assert.equal(await help.locator('.help-details-content').isVisible(), false);
    await help.getByRole('button', { name: '搜索隐私与服务说明' }).click();
    assert.ok(await help.getByText('检测只查询服务状态，不发起搜索。', { exact: false }).isVisible());
    await capture('search-explained');
  });
  await check('诊断与关于保留实际操作，构建信息默认折叠', async () => {
    await page.locator('#settings-tab-diagnostics').click();
    await settings.getByRole('button', { name: '导出日志 ZIP', exact: true }).waitFor();
    const logs = settings.locator('.help-details').filter({ hasText: '记录内容与保留规则' });
    assert.equal(await logs.locator('.help-details-content').isVisible(), false);
    await logs.locator('summary').click(); assert.ok(await logs.locator('.help-details-content').isVisible());
    await page.locator('#settings-tab-about').click();
    const build = settings.locator('.help-details').filter({ hasText: '构建信息' });
    assert.equal(await build.locator('.about-build-grid').isVisible(), false);
    await build.locator('summary').focus(); await page.keyboard.press('Space');
    assert.ok(await build.locator('.about-build-grid').isVisible());
    await settings.getByText(/此研发预览包未使用 Windows 代码签名/).waitFor();
    await capture('about-details');
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.externalRequests, []);
  report.nativeFixtureUnknown = await page.evaluate(() => window.__interactionBackend.unknown);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  if (page) await capture('failure').catch(() => undefined);
} finally {
  if (page) await writeFile(path.join(output, 'v8-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
}
