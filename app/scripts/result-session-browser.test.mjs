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
const baseline = process.argv.includes('--baseline');
const output = path.resolve(process.env.CODEGHOST_RESULT_OUTPUT ?? path.join(environment.repositoryRoot,
  '.dgb-local/result-new-session-20261104', (baseline ? 'before-' : 'after-') + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', baseline, scope: '真实Shell、80轮结果卡、120会话；合成IPC，无付费模型和个人数据', checks: [], errors: [], blocked: [], metrics: {} };
let server, browser, page;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom', plugins: [react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/result-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/result-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.blocked.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/result-preview?results');
  await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
  await page.locator('.assistant-conclusion').last().waitFor({ state: 'attached' });
  await page.evaluate(() => window.__interaction.flush());
  report.metrics.initial = await page.evaluate(() => ({ nodes: document.querySelectorAll('*').length,
    resultCards: document.querySelectorAll('.task-artifacts').length }));
  await check('普通文本与失败状态保留，结果详情默认不挂载', async () => {
    assert.equal(await page.locator('.msg-user').count(), 80);
    assert.equal(await page.locator('.assistant-conclusion').count(), 80);
    if (baseline) return;
    assert.equal(await page.locator('.task-artifacts').count(), 0);
    assert.equal(await page.locator('.task-result-details').count(), 80);
    await page.getByRole('status').filter({ hasText: '执行次数已用完' }).waitFor();
    assert.match(await page.locator('.task-result-warning').last().innerText(), /验证未通过（详见执行详情）/);
    assert.equal(await page.locator('.task-result-warning').last().getByRole('button', { name: '准备继续处理', exact: true }).isVisible(), true);
  });
  await check('按需展开才挂载成果和用量，收起卸载且不触发模型', async () => {
    if (baseline) return;
    const details = page.locator('.task-result-details').last();
    await details.locator('summary').first().click();
    await details.locator('.task-artifacts').waitFor();
    await details.locator('.task-usage > summary').click();
    assert.match(await details.innerText(), /输入.*2k/i);
    await details.locator('summary').first().focus(); await page.keyboard.press('Enter');
    await details.locator('.task-artifacts').waitFor({ state: 'detached' });
    await page.locator('.task-result-warning').last().getByRole('button', { name: '准备继续处理', exact: true }).click();
    assert.match(await page.locator('#chatInput').inputValue(), /继续/);
    assert.equal((await page.evaluate(() => window.__interactionBackend.calls)).filter(command => command === 'plugin:http|fetch').length, 0);
  });
  await check('真实Shell日志故障可关闭，连续新建不复活、不弹窗、不抢输入焦点', async () => {
    if (baseline) return;
    await page.locator('#chatInput').fill('日志故障也保留草稿'); await page.locator('#chatInput').focus();
    await page.evaluate(async () => {
      const base = window.__TAURI_INTERNALS__.invoke;
      window.__resultLogFault = true;
      const invoke = async (command, args) => {
        if (command === 'append_execution_logs') {
          if (window.__resultLogFault) throw new Error('synthetic read-only log directory');
          return null;
        }
        const result = await base(command, args);
        return command === 'execution_log_status' && window.__resultLogFault ? { ...result, active: false, lastError: 'synthetic read-only log directory' } : result;
      };
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
      window.__resultLogging = await import('/src/api/executionLog.ts');
      window.__resultLogging.initializeExecutionLogging();
      await window.__resultLogging.flushExecutionLogs().catch(() => undefined);
    });
    const dismiss = page.getByRole('button', { name: '暂时关闭日志提示', exact: true });
    await dismiss.waitFor();
    assert.equal(await page.locator('#chatInput').evaluate(element => document.activeElement === element), true);
    await page.screenshot({ path: path.join(output, 'shell-log-notice.png') });
    await dismiss.click();
    for (let index = 0; index < 5; index += 1) {
      await page.getByRole('button', { name: '新建对话', exact: true }).click();
      await page.locator('#chatInput').fill('新草稿继续输入');
      assert.equal(await dismiss.count(), 0); assert.equal(await page.getByRole('dialog').count(), 0);
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0', workspacePath: 'D:/fixture/interaction-project' } }));
      await page.locator('.assistant-conclusion').last().waitFor({ state: 'attached' });
    }
    await page.evaluate(async () => {
      window.__resultLogFault = false;
      window.__resultLogging.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' });
      await window.__resultLogging.flushExecutionLogs();
    });
    assert.equal(await dismiss.count(), 0);
  });
  await check('连续新建与返回长历史，P95不超过100ms、单次不超过250ms', async () => {
    const durations = [];
    const indexRequests = [];
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { defaultWorkspacePath: 'D:/fixture/default-location' } }));
    for (let index = 0; index < 20; index += 1) {
      const before = await page.evaluate(() => window.__interactionBackend.calls.filter(command => command === 'refresh_workspace_index').length);
      durations.push(await page.evaluate(async () => {
        const start = performance.now(); document.querySelector('.sidebar-new-conversation').click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return performance.now() - start;
      }));
      assert.equal(await page.locator('.assistant-conclusion').count(), 0);
      assert.equal(await page.locator('#chatInput').isVisible(), true);
      assert.equal(await page.getByRole('dialog').count(), 0);
      indexRequests.push(await page.evaluate(() => window.__interactionBackend.calls.filter(command => command === 'refresh_workspace_index').length) - before);
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0', workspacePath: 'D:/fixture/interaction-project' } }));
      await page.locator('.assistant-conclusion').last().waitFor({ state: 'attached' });
    }
    const sorted = [...durations].sort((left, right) => left - right);
    report.metrics.newSession = { samples: durations, indexRequests, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], maxMs: Math.max(...durations) };
    if (!baseline) { assert.ok(report.metrics.newSession.p95Ms <= 100); assert.ok(report.metrics.newSession.maxMs <= 250); assert.ok(indexRequests.every(count => count === 0)); }
  });
  await page.screenshot({ path: path.join(output, 'result-desktop.png'), fullPage: true });
  report.metrics.longTasks = await page.evaluate(() => window.__interactionLongTasks);
  report.unknown = await page.evaluate(() => window.__interactionBackend.unknown);
  assert.deepEqual(report.unknown, []); assert.deepEqual(report.errors, []); assert.deepEqual(report.blocked, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => undefined);
} finally {
  if (page) await writeFile(path.join(output, 'browser-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output }, null, 2)); await browser?.close(); await server?.close();
}
