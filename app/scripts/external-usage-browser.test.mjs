import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const app = path.resolve(import.meta.dirname, '..'), root = path.resolve(app, '..');
const output = path.join(root, '.dgb-local/cli-observation-20261212/browser-' + Date.now()); await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.CODEGHOST_BROWSER_MODULE || path.join(root, '.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report = { status: 'partial', scope: '生产CLI观察组件；合成原生历史，无真实CLI账号、密钥或账单', checks: [], errors: [], externalRequests: [] };
const check = async (name, fn) => { await fn(); report.checks.push(name); };
let browser, page, server;
try {
  await build({ root: app, configFile: false, envDir: false, publicDir: false, logLevel: 'warn', plugins: [tailwindcss(), react()],
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'),
      lib: { entry: path.join(app, 'src/__tests__/external-usage.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' }, minify: false } });
  server = createServer(async (request, response) => { try {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
    assert.match(name, /^\/[a-zA-Z0-9._-]+$/); response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(await readFile(path.join(output, 'web', name.slice(1))));
  } catch { response.writeHead(404).end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.externalRequests.push(route.request().url()); return route.abort(); });
  await page.goto(origin); await page.getByText('官方CLI缓存观测 · 2 次运行', { exact: true }).click();
  await check('重开组件读取持久计数，完整与局部流、未回传及淘汰分别呈现', async () => {
    const text = await page.locator('main').textContent(); assert.match(text, /180 Token（90.0%）/); assert.match(text, /原生输出流/);
    assert.match(text, /观察不完整/); assert.match(text, /1条无效事件/); assert.match(text, /另 1 次已记录运行未收到有效用量/); assert.match(text, /较早 4 次运行/);
    assert.equal(await page.evaluate(() => window.__cliUsageFixture.requests()), 1);
  });
  await check('反复读取不累加用量，历史损坏保留已显示计数并提示', async () => {
    await page.getByRole('button', { name: '重新读取已保存计数' }).click(); assert.equal(await page.locator('summary').textContent(), '官方CLI缓存观测 · 2 次运行');
    await page.evaluate(() => window.__cliUsageFixture.breakHistory()); await page.getByRole('button', { name: '重新读取已保存计数' }).click();
    await page.getByRole('status').waitFor(); assert.match(await page.getByRole('status').textContent(), /原记录保留/);
    assert.equal(await page.locator('summary').textContent(), '官方CLI缓存观测 · 2 次运行'); await page.screenshot({ path: path.join(output, 'history-kept.png') });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []); report.status = 'passed';
} catch (error) { report.error = String(error.stack ?? error); process.exitCode = 1; }
finally { if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); server?.close(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); }
