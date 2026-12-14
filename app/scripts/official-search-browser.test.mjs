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
const output = path.join(environment.repositoryRoot, '.dgb-local/official-search-20261102/browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { checks: [], external: [], errors: [], screenshots: [], status: 'not_run' };
let server, browser;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    plugins: [react()], appType: 'custom', resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/official-search-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/official-search-preview',
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/official-search.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  for (const viewport of [{ width: 1440, height: 960, scale: 1 }, { width: 1024, height: 768, scale: 1.25 }]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: viewport.scale, locale: 'zh-CN' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    let ready = false;
    let failed = false;
    let requests = 0;
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin === origin) return route.continue();
      if (request.url() === 'https://modelghost.cn/api/public/search/status') {
        requests += 1;
        assert.equal(request.method(), 'GET');
        assert.equal(request.postData(), null);
        if (failed) return route.fulfill({ status: 502, body: 'secret raw upstream error' });
        return route.fulfill({ contentType: 'application/json', json: { code: 0, data: { ready,
          error_code: ready ? null : 'SEARCH_NOT_CONFIGURED', message: 'must-not-display' } } });
      }
      report.external.push(request.url());
      return route.abort();
    });
    await page.goto(origin + '/official-search-preview');
    await page.getByRole('heading', { name: '联网搜索' }).waitFor();
    await page.getByText('官方搜索（默认）', { exact: true }).waitFor();
    assert.equal(await page.getByRole('switch', { name: '开启联网搜索' }).getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByLabel('搜索 API Key').count(), 0);
    assert.equal(requests, 0);
    await page.getByRole('button', { name: '检测官网服务' }).click();
    await page.getByRole('status').filter({ hasText: '尚未完成配置' }).waitFor();
    ready = true;
    await page.getByRole('button', { name: '检测官网服务' }).click();
    await page.getByRole('status').filter({ hasText: '实际可用性以搜索请求为准' }).waitFor();
    failed = true;
    await page.getByRole('button', { name: '检测官网服务' }).click();
    await page.getByRole('status').filter({ hasText: 'HTTP 502' }).waitFor();
    assert.ok(!(await page.locator('body').innerText()).includes('secret'));
    await page.getByText('自定义搜索供应商（高级）', { exact: true }).click();
    await page.getByRole('button', { name: '选择 Tavily', exact: true }).click();
    await page.getByLabel('搜索 API Key').fill('synthetic-local-test-key');
    await page.getByLabel('搜索服务地址').fill('https://custom.example/search');
    await page.getByRole('button', { name: '使用官方搜索' }).click();
    assert.equal(await page.getByLabel('搜索 API Key').count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.agent-settings.v1')).webSearchApiKey), 'synthetic-local-test-key');
    await page.getByRole('switch', { name: '开启联网搜索' }).click();
    await page.reload();
    assert.equal(await page.getByRole('switch', { name: '开启联网搜索' }).getAttribute('aria-checked'), 'false');
    await page.evaluate(() => localStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({
      webSearchProvider: 'searxng', webSearchEndpoint: '', webSearchApiKey: '', webSearchEnabled: true,
    })));
    await page.reload();
    assert.equal(await page.getByRole('button', { name: '当前使用', exact: true }).isDisabled(), true);
    assert.equal(await page.getByLabel('搜索服务地址').count(), 0);
    await page.getByText('自定义搜索供应商（高级）', { exact: true }).click();
    await page.getByRole('button', { name: '选择 SearXNG（自建）', exact: true }).click();
    await page.getByLabel('搜索服务地址').fill('https://self-hosted.example/search');
    await page.reload();
    assert.equal(await page.getByLabel('搜索服务地址').inputValue(), 'https://self-hosted.example/search');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const screenshot = 'search-' + viewport.width + '-scale-' + viewport.scale + '.png';
    await page.screenshot({ path: path.join(output, screenshot), fullPage: true });
    report.screenshots.push(screenshot);
    report.checks.push({ viewport, requests, defaultOfficial: true, truthfulStatus: true,
      advancedPreserved: true, disabledPreserved: true, legacyMigrated: true, searxngConfigurable: true, overflow: false });
    await context.close();
  }
  assert.deepEqual(report.external, []);
  assert.deepEqual(report.errors, []);
  report.status = 'implemented';
} catch (error) {
  report.status = 'partial'; report.errors.push(error.stack ?? String(error)); process.exitCode = 1;
} finally {
  await browser?.close(); await server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
