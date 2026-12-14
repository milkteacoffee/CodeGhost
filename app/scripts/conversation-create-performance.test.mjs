import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_CREATE_PERFORMANCE_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/conversation-create-performance'));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell，120合成会话、80轮历史，20次新建/返回；无个人数据和付费请求', errors: [], external: [], metrics: {} };
let server, browser, context, page;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom', plugins: [react()],
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/create-performance', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/create-performance', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  page = await context.newPage(); page.setDefaultTimeout(20_000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/create-performance?results');
  await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
  await page.locator('.assistant-conclusion').last().waitFor({ state: 'attached' });
  const before = await page.evaluate(() => JSON.stringify(window.__interaction.read().sessions));
  assert.equal(await page.locator('.assistant-conclusion').count(), 80);
  const durations = [];
  for (let index = 0; index < 20; index += 1) {
    durations.push(await page.evaluate(async () => {
      const button = document.querySelector('.sidebar-new-conversation');
      const start = performance.now(); button.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return performance.now() - start;
    }));
    assert.equal(await page.locator('#sidebar-panel').isVisible(), true);
    assert.equal(await page.locator('.chat-scroll').count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByRole('button', { name: '新建对话', exact: true }).count(), 1);
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } }));
    await page.locator('.assistant-conclusion').last().waitFor({ state: 'attached' });
  }
  const sorted = [...durations].sort((left, right) => left - right);
  report.metrics = { samples: durations, p95: sorted[Math.ceil(sorted.length * .95) - 1], maximum: sorted.at(-1),
    sessions: await page.evaluate(() => window.__interaction.read().sessions.work.length) };
  assert.ok(report.metrics.p95 <= 100, JSON.stringify(report.metrics));
  assert.ok(report.metrics.maximum <= 250, JSON.stringify(report.metrics));
  assert.equal(await page.evaluate(() => JSON.stringify(window.__interaction.read().sessions)), before);
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.screenshot({ path: path.join(output, 'history-and-new-conversation.png') });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error); process.exitCode = 1;
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
}
console.log(JSON.stringify(report, null, 2));
