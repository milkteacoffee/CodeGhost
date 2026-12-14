import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local/context-handoff-20261123/browser-focused');
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实 Shell 与上下文组件；合成原生 KV，无外部模型请求', checks: [], errors: [], external: [] };
let server, browser, context, page;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], publicDir: path.join(environment.appRoot, 'public'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/context-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/context-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/background-context.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const saved = sessionStorage.getItem('context-request-restart');
    if (saved) for (const [key, value] of JSON.parse(saved)) window.__interactionBackend.disk.set(key, value);
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/context-preview', { waitUntil: 'domcontentloaded' });
  const button = page.getByRole('button', { name: '查看上下文用量' });
  await button.waitFor();
  await page.evaluate(async () => {
    const api = await import('/src/api/contextUsage.ts');
    const text = 'x'.repeat((645930 - 4) * 4);
    const measured = api.measureContextUsage([{ role: 'user', content: text }], [],
      { providerId: 'oneapi', model: 'fixture-context', protocol: 'openai', endpoint: 'https://fixture.invalid/v1' });
    window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main',
      patch: { status: 'done', memory: undefined, messages: [{ t: 'user', text }],
        contextUsage: api.withReportedContextUsage(measured, 884168) } } });
  });
  await button.click();
  const panel = page.getByRole('region', { name: '上下文用量明细' });
  await panel.getByText('用量与记忆详情', { exact: true }).click();
  assert.match(await panel.locator('.context-usage-total b').innerText(), /≈884\.17K/);
  assert.match(await panel.textContent(), /本地估算 · 645\.93K/);
  assert.match(await panel.textContent(), /供应商校准系数：×1\.37/);
  assert.match(await panel.textContent(), /缓存命中仍占窗口/);
  assert.match(await panel.textContent(), /最近请求输入：884\.17K Token（供应商回传）/);
  await panel.screenshot({ path: path.join(output, 'provider-calibrated-context.png') });
  report.checks.push('顶部显示校准占用；分类与最近供应商输入独立标注');
  await page.evaluate(async () => {
    await window.__background.flush();
    sessionStorage.setItem('context-request-restart', JSON.stringify([...window.__interactionBackend.disk]));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await button.click();
  assert.match(await panel.locator('.context-usage-total b').innerText(), /≈884\.17K/);
  report.checks.push('重新加载后真实原生 KV 合成存储保留校准');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main',
    patch: { messages: [{ t: 'user', text: '压缩后的保留摘要' }] } } }));
  await button.click();
  assert.ok(!(await panel.locator('.context-usage-total b').innerText()).includes('884.17K'));
  assert.match(await panel.textContent(), /本地估算 · 12/);
  report.checks.push('压缩后按剩余内容校准，读数释放而不沿用旧输入总量');
  await page.keyboard.press('Escape');
  const recovered = await page.evaluate(async () => {
    const { contextTarget } = await import('/src/api/contextCalibration.ts');
    const { measureContextUsage } = await import('/src/api/contextUsage.ts');
    const { sessionHistory } = await import('/src/api/sessionHistory.ts');
    const api = window.__background;
    api.dispatch({ type: 'SET', payload: { ctxMax: 1000000 } });
    const messages = Array.from({ length: 106 }, (_, index) => [
      { t: 'user', id: 'legacy-user-' + index, text: '合成旧任务' },
      { t: 'activity' },
      ...(index < 23 ? [{ t: 'text', text: '合成结果', contextMessages: [{ role: 'assistant', content: '',
        toolExchange: [{ call: { id: 'old-' + index, name: 'read_file', arguments: {} }, content: 'x'.repeat(139000), isError: false }] }] }]
        : [{ t: 'error', text: 'HTTP 400: Your input exceeds the context window of this model.' }]),
    ]).flat();
    const current = api.snapshot().sessions.work.find(item => item.id === 'context-main');
    const usage = { ...measureContextUsage(sessionHistory(messages), [], contextTarget('openai', 'fixture-model')),
      observedAt: Date.now() - 1000, calibration: 1 };
    const session = { ...current, messages, memory: undefined, contextUsage: usage, turnCount: 106, status: 'err' };
    api.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: session } });
    let summaryCalls = 0;
    const prepared = await api.prepare({ text: '继续合成任务', retry: true },
      { session, providerId: 'openai', model: 'fixture-model', maxContextTokens: 1000000 },
      { persist: patch => api.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch } }),
        compact: async () => { summaryCalls++; throw new Error('不应请求摘要模型'); } });
    return { count: messages.length, turns: prepared.turnCount, folded: prepared.folded, summaryCalls,
      before: usage.estimatedTotal, after: measureContextUsage(prepared.history, []).estimatedTotal,
      covered: prepared.memory.coveredMessages };
  });
  assert.equal(recovered.count, 318); assert.equal(recovered.turns, 106);
  assert.equal(recovered.folded.reason, 'provider-rejection'); assert.equal(recovered.summaryCalls, 0);
  assert.ok(recovered.after < 10000); assert.equal(recovered.covered, recovered.count);
  await button.click();
  await panel.getByText('上游超限，自动整理', { exact: true }).waitFor();
  assert.match(await panel.textContent(), /原始聊天记录保留/);
  await panel.screenshot({ path: path.join(output, 'provider-rejection-compaction.png') });
  report.checks.push('旧106轮失败会话低于配置窗口，重试仍先本地整理；原记录不删且无摘要模型调用');
  await page.evaluate(async () => {
    await window.__background.flush();
    sessionStorage.setItem('context-request-restart', JSON.stringify([...window.__interactionBackend.disk]));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await button.waitFor();
  const persisted = await page.evaluate(() => {
    const session = window.__background.snapshot().sessions.work.find(item => item.id === 'context-main');
    return { count: session.messages.length, covered: session.memory.coveredMessages,
      budget: session.contextUsage.recoveryInputBudget, rejection: !!session.contextUsage.rejection };
  });
  assert.equal(persisted.count, recovered.count); assert.equal(persisted.covered, recovered.covered);
  assert.ok(persisted.budget > 0); assert.equal(persisted.rejection, true);
  report.checks.push('重启保留摘要边界、原记录数量和同会话恢复目标');
  await page.evaluate(async () => {
    const { withReportedContextUsage } = await import('/src/api/contextUsage.ts');
    const api = window.__background;
    const session = api.snapshot().sessions.work.find(item => item.id === 'context-main');
    api.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id,
      patch: { contextUsage: withReportedContextUsage(session.contextUsage, 2000) } } });
  });
  await button.click();
  await panel.getByText('新窗口已启用', { exact: true }).waitFor();
  assert.match(await panel.textContent(), /不是零 Token/);
  assert.match(await panel.textContent(), /当前上下文/);
  assert.ok(!(await panel.locator('.context-usage-total b').innerText()).includes('M /'));
  await panel.screenshot({ path: path.join(output, 'fresh-context-window.png') });
  report.checks.push('交接后展示真实低占用与新窗口状态，明确摘要仍占Token而非伪造0');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error);
  if (page) await page.screenshot({ path: path.join(output, 'failed.png') });
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
}
