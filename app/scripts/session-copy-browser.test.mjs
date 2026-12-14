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
const output = path.resolve(process.env.CODEGHOST_COPY_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/session-copy-browser'));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell点击复制与生产续做准备；合成会话和IPC，不调用付费模型', checks: [], errors: [] };
let server, browser;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom', plugins: [react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  server.middlewares.use('/copy-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/copy-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(interactionBackendFixture);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/copy-preview');
  await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
  await page.evaluate(async () => {
    const { createContinuationTracker } = await import('/src/api/continuationState.ts');
    const tracker = createContinuationTracker('interaction-session-0', 'D:/fixture/interaction-project');
    tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.cjs'] } },
      { success: false, error: 'synthetic failure', result: { success: false, exit_code: 1, workspace_changes: { paths: [], total: 0, complete: true } } }, false);
    window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: {
      continuationState: tracker.snapshot(), memory: { text: '合成项目约定', version: 1, source: 'manual' } } } });
  });
  const source = await page.evaluate(() => window.__interaction.read().sessions.work[0]);
  for (const [index, theme] of ['dark', 'light'].entries()) {
    await page.evaluate(value => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: value } }), theme);
    await page.getByRole('button', { name: '更多会话操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '复制为新会话', exact: true }).click();
    await page.waitForFunction(previous => window.__interaction.read().sessionId !== previous, index === 0 ? source.id : report.lastCopyId);
    const result = await page.evaluate(async () => {
      const state = window.__interaction.read();
      const copy = state.sessions.work.find(session => session.id === state.sessionId);
      const { prepareSessionTurn } = await import('/src/api/sessionTurn.ts');
      const { createContinuationTracker } = await import('/src/api/continuationState.ts');
      const prepared = await prepareSessionTurn({ text: '继续开发下一个版本' }, { session: copy, providerId: 'openai', model: 'fixture-model' }, { persist: () => {} });
      const tracker = createContinuationTracker(copy.id, copy.workspacePath, prepared.continuationState);
      return { copy, state: tracker.snapshot(), original: state.sessions.work.find(session => session.id === 'interaction-session-0') };
    });
    assert.equal(result.copy.messages.length, source.messages.length);
    assert.equal(result.copy.continuationState.sessionId, result.copy.id);
    assert.equal(result.state.sessionId, result.copy.id);
    assert.equal(result.state.commands.length, 1);
    assert.notEqual(result.state.taskId, source.continuationState.taskId);
    assert.deepEqual(result.original, source);
    assert.equal(result.copy.memory.text, source.memory.text);
    report.lastCopyId = result.copy.id;
    report.checks.push(theme + '主题真实按钮复制后可准备续做，原会话保持不变');
    await page.screenshot({ path: path.join(output, 'copy-' + theme + '.png') });
  }
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = String(error?.stack || error); process.exitCode = 1; }
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close();
}
