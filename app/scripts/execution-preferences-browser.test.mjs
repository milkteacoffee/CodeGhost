import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
const output = path.resolve(env.repositoryRoot, process.env.CODEGHOST_EXECUTION_SETTINGS_EVIDENCE || '.dgb-local/composer-control-20261208/settings-01');
await mkdir(output, { recursive: true });
const report = { status: 'partial', checks: [], errors: [], scope: '真实双端设置组件与共享配置API，合成KV，外网和真实电脑输入禁用' };
let browser, server;
try {
  await build({ root: env.appRoot, envDir: false, publicDir: false, configFile: false, logLevel: 'warn',
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'), sourcemap: true,
      lib: { entry: path.join(env.appRoot, 'src/__tests__/execution-preferences.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' } } });
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end('<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'); return; }
    if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
    try { response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(await readFile(path.join(output, 'web', name.slice(1)))); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  for (const ide of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 940 } });
    await page.addInitScript(interactionBackendFixture);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    page.on('pageerror', error => report.errors.push(String(error)));
    await page.coverage.startJSCoverage();
    await page.goto(origin + (ide ? '/?ide&read-fail' : '/?read-fail'));
    const toggle = page.getByRole('switch', { name: '允许 Agent 截屏并模拟鼠标键盘', exact: true });
    await page.getByRole('alert').first().waitFor();
    assert.equal(await toggle.count(), 0);
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await page.getByRole('alert').first().waitFor();
    await page.evaluate(() => { window.__executionSettings.readFail = false; });
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await toggle.waitFor(); assert.equal(await toggle.isChecked(), false);
    await toggle.click();
    await page.evaluate(() => { window.__executionSettings.fail = true; });
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成保存故障' }).waitFor();
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await page.evaluate(() => JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1') || '{}').executionAccess?.computerEnabled), undefined);
    await page.evaluate(() => { window.__executionSettings.fail = false; });
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('已保存，下次任务生效', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1')).executionAccess.computerEnabled), true);
    const security = ide ? page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '安全与权限', exact: true }) : page.getByRole('tab', { name: '安全与权限', exact: true });
    await security.click();
    await page.getByRole('combobox', { name: '默认资源访问范围' }).selectOption('machine');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('已保存，下次任务生效', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1')).executionAccess), { accessScope: 'machine', computerEnabled: true });
    const capabilities = ide ? page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '能力设置', exact: true }) : page.getByRole('tab', { name: '能力设置', exact: true });
    await capabilities.click(); await toggle.waitFor(); assert.equal(await toggle.isChecked(), true);
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await toggle.waitFor(); assert.equal(await toggle.isChecked(), true);
    await toggle.click(); await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('已保存，下次任务生效', { exact: true }).waitFor();
    for (const theme of ['dark', 'light']) {
      await page.locator('#app').evaluate((element, value) => { element.dataset.theme = value; document.documentElement.dataset.theme = value; }, theme);
      assert.ok(await page.locator('.execution-preferences-card').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return rect.width > 400 && rect.right <= innerWidth && getComputedStyle(element).paddingTop === '18px';
      }));
      await page.screenshot({ path: path.join(output, (ide ? 'ide' : 'pc') + '-' + theme + '.png') });
    }
    await writeFile(path.join(output, (ide ? 'ide' : 'pc') + '-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
    report.checks.push((ide ? 'IDE' : 'PC') + '电脑默认关闭、保存失败保留、重试成功、范围独立、切页读取和关闭能力通过');
    await page.close();
  }
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.failure = error.stack; process.exitCode = 1; }
finally { await browser?.close(); server?.closeAllConnections(); server?.close(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); }
