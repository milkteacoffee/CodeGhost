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
const output = path.resolve(process.env.CODEGHOST_LOG_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'result-new-session-20261104', 'logs-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实React桌面浏览器；合成IPC，不读取个人配置、不访问外部服务', checks: [], errors: [], external: [], screenshots: [] };
let server, browser, page;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
const capture = async name => {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png');
};
const change = async (view, configured = false) => {
  await page.evaluate(({ view, configured }) => window.__executionLogFixture.change(view, configured), { view, configured });
  await page.waitForTimeout(70);
};
const set = values => page.evaluate(values => Object.assign(window.__executionLogFixture, values), values);
const calls = command => page.evaluate(command => window.__executionLogFixture.calls.filter(call => call.command === command), command);
const button = name => page.getByRole('button', { name, exact: true });
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    cacheDir: path.join(output, 'vite-cache'), optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/execution-log.browser.tsx')],
      include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/plugin-dialog'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/execution-log-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/execution-log-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/execution-log.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.addInitScript(() => {
    window.__logPolls = [];
    const original = window.setInterval;
    window.setInterval = (callback, delay, ...args) => {
      if (delay === 30000) window.__logPolls.push(callback);
      return original(callback, delay, ...args);
    };
  });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
  await page.goto(origin + '/execution-log-preview');
  await check('首次启动展示默认日志位置、隐私说明与可访问对话框', async () => {
    await page.getByRole('dialog', { name: '选择执行日志保存位置' }).waitFor();
    assert.match(await page.getByLabel('日志保存目录', { exact: true }).inputValue(), /CodeGhost.*log/);
    const rules = page.getByRole('dialog').locator('.help-details').filter({ hasText: '记录内容与保留规则' });
    assert.equal(await rules.locator('.help-details-content').isVisible(), false);
    await rules.locator('summary').click();
    assert.match(await page.getByRole('dialog').innerText(), /不保存密钥、提示词、源码/);
    await rules.locator('summary').click();
    await button('选择日志文件夹').focus(); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('[role="dialog"]')), true);
    await capture('first-run-1440-dark');
  });
  await check('选择目录取消不更改设置；自选目录确认后持久化且下次不再弹出', async () => {
    const previous = await page.getByLabel('日志保存目录', { exact: true }).inputValue(); await button('选择日志文件夹').click();
    assert.equal(await page.getByLabel('日志保存目录', { exact: true }).inputValue(), previous);
    assert.equal((await calls('configure_execution_log')).length, 0);
    await set({ directory: 'D:/synthetic/排查日志' }); await button('选择日志文件夹').click();
    assert.equal((await calls('configure_execution_log')).length, 0);
    await button('确认日志目录并继续').click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal((await calls('configure_execution_log')).at(-1).args.directory, 'D:/synthetic/排查日志');
    await change('notice', true); assert.equal(await page.getByRole('dialog').count(), 0);
  });
  await check('设置支持选择、恢复默认、保存和再次读取，旧日志不自动搬动', async () => {
    await change('settings', true); await page.getByRole('region', { name: '执行日志' }).waitFor();
    assert.equal(await page.getByLabel('日志保存目录', { exact: true }).isVisible(), false);
    await page.locator('summary').filter({ hasText: /^日志目录$/ }).click();
    assert.equal(await page.getByLabel('日志保存目录', { exact: true }).isVisible(), true);
    await set({ directory: 'D:/synthetic/custom-logs' }); await button('选择日志文件夹').click(); await button('保存日志目录').click();
    await page.getByText(/旧目录里的日志不会自动移动或删除/).waitFor();
    await button('刷新日志状态').click(); assert.equal(await page.getByLabel('日志保存目录', { exact: true }).inputValue(), 'D:/synthetic/custom-logs');
    await button('使用默认日志目录').click(); await button('保存日志目录').click();
    await page.getByText(/旧目录里的日志不会自动移动或删除/).waitFor(); await capture('settings-1440-dark');
  });
  await check('选择器失败、保存无权限和保存后无法写入均明确提示', async () => {
    await set({ failChoose: true }); await button('选择日志文件夹').click(); await page.getByRole('alert').filter({ hasText: '文件夹选择失败' }).waitFor();
    await set({ failChoose: false, failConfigure: true }); await button('保存日志目录').click(); await page.getByRole('alert').filter({ hasText: '日志目录未保存' }).waitFor();
    await set({ failConfigure: false, savedInactive: true }); await button('保存日志目录').click(); await page.getByRole('alert').filter({ hasText: '文件写入失败' }).first().waitFor();
    await set({ savedInactive: false }); await button('保存日志目录').click(); await page.getByText(/旧目录里的日志不会自动移动或删除/).waitFor();
  });
  await check('启动状态读取失败不阻断平台，提供日志设置入口并能重试', async () => {
    await change('notice', true); await set({ failStatus: true });
    await page.evaluate(async () => { window.__executionLogFixture.failAppend = true; await window.__executionLogFixture.samples(); });
    await button('检查日志设置').waitFor(); await button('检查日志设置').click();
    await page.getByRole('alert').filter({ hasText: '无法读取日志状态' }).waitFor();
    await set({ failStatus: false, failAppend: false }); await page.evaluate(() => window.__executionLogFixture.samples()); await button('刷新日志状态').click();
    await page.getByText('正在本地记录', { exact: false }).waitFor();
    await page.evaluate(() => window.__executionLogFixture.samples()); await button('刷新日志状态').click();
  });
  await check('模型和文件失败进入脱敏时间线，ZIP取消不会导出', async () => {
    await page.evaluate(() => window.__executionLogFixture.samples()); const before = (await calls('export_execution_logs')).length;
    await set({ exportPath: null }); await button('导出日志 ZIP').click(); assert.equal((await calls('export_execution_logs')).length, before);
    const logs = await page.evaluate(() => JSON.stringify(window.__executionLogFixture.logs));
    assert.match(logs, /authentication/); assert.match(logs, /not_file/);
    for (const secret of ['synthetic-secret', 'private-provider', 'private-model', 'private-session', 'private-project']) assert.ok(!logs.includes(secret));
  });
  await check('日志故障不抢焦点、不遮挡草稿，可关闭且同一故障轮询不复活，恢复后新故障再提醒', async () => {
    await change('notice', true);
    const input = page.getByRole('textbox', { name: '不受日志故障影响的草稿' });
    await input.fill('连续新建时也保留正常输入'); await input.focus();
    await page.evaluate(async () => { window.__executionLogFixture.failAppend = true; await window.__executionLogFixture.samples(); });
    await button('暂时关闭日志提示').waitFor();
    assert.equal(await input.evaluate(element => document.activeElement === element), true);
    const overlaps = await page.evaluate(() => {
      const notice = document.querySelector('.execution-log-notice').getBoundingClientRect();
      const input = document.querySelector('textarea').getBoundingClientRect();
      return notice.bottom > input.top && notice.top < input.bottom && notice.right > input.left && notice.left < input.right;
    });
    assert.equal(overlaps, false); await capture('dismissible-log-notice');
    await button('暂时关闭日志提示').click();
    const before = (await calls('execution_log_status')).length;
    await page.evaluate(() => { for (let index = 0; index < 20; index += 1) window.__logPolls.forEach(poll => poll()); });
    await page.waitForTimeout(100);
    assert.ok((await calls('execution_log_status')).length - before <= 2, '状态请求应合并而不是每次轮询重复扫描目录');
    await page.evaluate(() => window.__executionLogFixture.samples());
    assert.equal(await button('暂时关闭日志提示').count(), 0);
    await page.evaluate(async () => { window.__executionLogFixture.failAppend = false; await window.__executionLogFixture.samples(); });
    await page.waitForTimeout(70);
    await page.evaluate(async () => { window.__executionLogFixture.failAppend = true; await window.__executionLogFixture.samples(); });
    await button('暂时关闭日志提示').waitFor();
    await button('暂时关闭日志提示').focus(); await page.keyboard.press('Space');
    assert.equal(await button('暂时关闭日志提示').count(), 0);
    assert.equal(await input.inputValue(), '连续新建时也保留正常输入');
    await page.evaluate(async () => { window.__executionLogFixture.failAppend = false; await window.__executionLogFixture.samples(); });
    await change('settings', true);
  });
  await check('ZIP导出等待日志并携带版本及丢失计数，不自动上传', async () => {
    await set({ exportPath: 'D:/synthetic/CodeGhost-日志.zip' }); await button('导出日志 ZIP').click();
    await page.getByText(/日志包已保存到/).waitFor(); const exported = (await calls('export_execution_logs')).at(-1);
    assert.equal(exported.args.productVersion, 'v0.0.0.999'); assert.equal(exported.args.path, 'D:/synthetic/CodeGhost-日志.zip');
    assert.ok(exported.args.droppedEvents > 0); await capture('zip-export-success-1440');
  });
  await check('ZIP保存窗口或压缩失败不会冒称已保存，跳过异常记录有提醒', async () => {
    await set({ failSaveDialog: true }); await button('导出日志 ZIP').click(); await page.getByRole('alert').filter({ hasText: '日志导出未完成' }).waitFor();
    await set({ failSaveDialog: false, failExport: true }); await button('导出日志 ZIP').click(); await page.getByRole('alert').filter({ hasText: '目标已存在' }).waitFor();
    assert.equal(await page.getByText(/日志包已保存到/).count(), 0);
    await set({ failExport: false, skippedRecords: 2 }); await button('导出日志 ZIP').click(); await page.getByText(/2 条无效记录/).waitFor();
  });
  await check('首次确认后写入失败保持对话框，可换目录恢复', async () => {
    await change('notice'); await page.getByRole('dialog').waitFor(); await set({ savedInactive: true });
    await button('确认日志目录并继续').click(); await page.getByRole('dialog').getByRole('alert').first().waitFor();
    assert.equal(await page.getByRole('dialog').count(), 1); await set({ savedInactive: false });
    await button('使用默认日志目录').click(); await button('确认日志目录并继续').click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
  });
  await check('暂不设置与Esc不伪造已确认，下次启动仍提醒', async () => {
    await change('notice'); await page.getByRole('dialog').waitFor(); const before = (await calls('configure_execution_log')).length;
    await button('稍后设置日志目录').click(); assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal((await calls('configure_execution_log')).length, before);
    await change('notice'); await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape'); assert.equal(await page.getByRole('dialog').count(), 0);
  });
  await check('桌面1100窗口与1024/125%CSS缩放无横向溢出，浅深主题可读', async () => {
    await change('notice'); await page.setViewportSize({ width: 1100, height: 760 }); await page.getByRole('dialog').waitFor();
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getBoundingClientRect().width === 720);
    assert.equal(await page.getByRole('dialog').evaluate(element => element.getBoundingClientRect().width), 720);
    await capture('first-run-1100-dark');
    await page.setViewportSize({ width: 1024, height: 768 }); await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; document.getElementById('app').dataset.theme = 'light'; });
    assert.equal(await page.getByRole('dialog').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(255, 255, 255)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await capture('first-run-1024-125-light');
    await page.keyboard.press('Escape'); await change('settings', true);
    await page.evaluate(() => { document.getElementById('app').dataset.theme = 'light'; });
    await page.locator('summary').filter({ hasText: /^日志目录$/ }).click();
    assert.equal(await page.getByLabel('日志保存目录', { exact: true }).evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(255, 255, 255)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await capture('settings-1024-125-light'); await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('React错误边界接入日志且不保存异常私密原文', async () => {
    await change('boundary', true); await page.getByRole('alert', { name: '' }).filter({ hasText: '合成界面错误已隔离' }).waitFor();
    await page.waitForTimeout(350); const logs = await page.evaluate(() => JSON.stringify(window.__executionLogFixture.logs));
    assert.match(logs, /error_boundary/); assert.ok(!logs.includes('synthetic-private-render-error'));
  });
  await writeFile(path.join(output, 'browser-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); if (page) await capture('failure').catch(() => undefined); throw error; }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ...report, output }, null, 2)); await browser?.close(); await server?.close(); }
