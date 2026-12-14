import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_TRACE_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'model-trace-browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实React桌面浏览器与合成IPC；不访问真实模型或用户数据', checks: [], errors: [], external: [], screenshots: [] };
let server, browser, page;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
const set = values => page.evaluate(values => Object.assign(window.__modelTraceFixture, values), values);
const calls = command => page.evaluate(command => window.__modelTraceFixture.calls.filter(call => call.command === command), command);
const button = name => page.getByRole('button', { name, exact: true });
const select = async (name, option) => {
  await page.getByRole('combobox', { name, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};
const capture = async name => {
  await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png');
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    plugins: [tailwindcss(), react()], appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/model-trace.browser.tsx')] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/model-trace-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/model-trace-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/model-trace.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
  await page.goto(origin + '/model-trace-preview');
  await check('默认关闭、帮助收纳，不预先开启正文', async () => {
    await page.getByText('采集已关闭', { exact: false }).waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Trace采集范围' }).innerText(), '关闭（默认）');
    assert.equal((await calls('configure_model_trace')).length, 0);
    assert.equal(await page.locator('.help-details-content').isVisible(), false);
    await capture('settings-1440-dark');
  });
  await check('正文需要明确确认，启用后显示持续采集提示', async () => {
    await select('Trace采集范围', '元数据 + 脱敏请求正文');
    assert.equal(await button('保存 Trace 设置').isDisabled(), true);
    await page.getByRole('checkbox').check(); await button('保存 Trace 设置').click();
    await page.getByText('模型Trace采集中 · 含脱敏请求正文', { exact: true }).waitFor();
    assert.equal((await calls('configure_model_trace')).at(-1).args.contentAcknowledged, true);
    await capture('content-authorized-1440-dark');
  });
  await check('元数据与保留期可保存，关闭停止新增而不冒充删除旧正文', async () => {
    await select('Trace采集范围', '仅请求元数据'); await select('Trace保留期', '7天');
    await button('保存 Trace 设置').click(); await page.getByText('模型Trace采集中 · 仅元数据', { exact: true }).waitFor();
    assert.deepEqual((await calls('configure_model_trace')).at(-1).args.policy, { mode: 'metadata', retentionDays: 7 });
    await select('Trace采集范围', '关闭（默认）'); await button('保存 Trace 设置').click();
    await page.getByText('已停止新增采集，旧记录按保留策略保留。', { exact: true }).waitFor();
    assert.equal(await page.getByText('模型Trace采集中 · 仅元数据', { exact: true }).count(), 0);
  });
  await check('取消导出不调用写盘；ZIP显式保存并带版本与缺失范围', async () => {
    await button('导出 ZIP').click(); assert.equal((await calls('export_model_trace')).length, 0);
    await set({ exportPath: 'D:/synthetic/audit.zip' }); await button('导出 ZIP').click();
    await page.getByText('已导出 3 条事件。', { exact: false }).waitFor();
    const args = (await calls('export_model_trace')).at(-1).args;
    assert.equal(args.path, 'D:/synthetic/audit.zip'); assert.equal(args.productVersion, 'v0.0.3.11');
  });
  await check('配置和导出故障可见，正常输入不被阻断', async () => {
    await set({ failConfigure: true }); await button('保存 Trace 设置').click();
    await page.getByRole('alert').filter({ hasText: '未确认保存' }).waitFor();
    await page.getByLabel('正常开发草稿').fill('任务继续');
    await set({ failConfigure: false, failExport: true }); await button('导出 ZIP').click();
    await page.getByRole('alert').filter({ hasText: '导出未完成' }).waitFor();
    assert.equal(await page.getByLabel('正常开发草稿').inputValue(), '任务继续');
    await set({ failExport: false });
  });
  await check('状态失败不擅自开启，刷新后可恢复设置', async () => {
    await set({ failStatus: true }); await page.evaluate(() => window.__modelTraceFixture.remount());
    await page.getByRole('alert').filter({ hasText: '无法读取' }).waitFor();
    assert.equal(await button('保存 Trace 设置').isDisabled(), true);
    await set({ failStatus: false }); await button('刷新 Trace 状态').click();
    await page.getByText('采集已关闭', { exact: false }).waitFor();
    assert.equal(await button('保存 Trace 设置').isDisabled(), false);
  });
  await check('写盘故障提供可见缺失警告，不改变模型输出或自动重发', async () => {
    await select('Trace采集范围', '仅请求元数据'); await button('保存 Trace 设置').click();
    await set({ failAppend: true });
    assert.equal(await page.evaluate(() => window.__modelTraceFixture.sample()), 'synthetic-result');
    await page.getByText('模型Trace存在未保存记录', { exact: true }).waitFor();
    await set({ failAppend: false });
    await button('导出 ZIP').click();
    assert.ok((await calls('export_model_trace')).at(-1).args.clientDroppedEvents > 0);
  });
  await check('桌面1440/1100及125%缩放浅深主题均无水平溢出，帮助可展开', async () => {
    await page.locator('.help-details summary').click();
    await page.getByText('本地文件可被本机用户修改或删除', { exact: false }).waitFor();
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', '1'], [1100, 800, 'dark', '1'], [1100, 800, 'light', '1.25']]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ theme, zoom }) => { document.getElementById('app').dataset.theme = theme; document.documentElement.style.zoom = zoom; }, { theme, zoom });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await capture('settings-' + width + '-' + theme + '-' + zoom);
    }
  });
  await writeFile(path.join(output, 'browser-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); if (page) await capture('failure').catch(() => undefined); throw error; }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ...report, output }, null, 2)); await browser?.close(); await server?.close(); }
