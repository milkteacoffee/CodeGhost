import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
assert(process.env.CODEGHOST_PROMPT_SHARE_OUTPUT, '必须提供独立证据目录');
const output = path.resolve(env.repositoryRoot, process.env.CODEGHOST_PROMPT_SHARE_OUTPUT);
assert(output.startsWith(path.join(env.repositoryRoot, '.dgb-local') + path.sep));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实React Shell与Agent循环，合成SSE、IPC、剪贴板及保存目标；非真实Provider或桌面', checks: [], errors: [] };
let browser, server, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  await build({ root: env.appRoot, configFile: false, envDir: false, publicDir: false, logLevel: 'warn',
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'), sourcemap: true,
      lib: { entry: path.join(env.appRoot, 'src/__tests__/execution-actions.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' } } });
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
    if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
    try { response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(await readFile(path.join(output, 'web', name.slice(1)))); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  for (const width of [1440, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
    await page.addInitScript({ content: '(' + interactionBackendFixture.toString() + ')();' });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/?fixture=workbench');
    await page.waitForFunction(() => window.__executionActionsReport?.status !== undefined, { timeout: 60000 });
    const actions = await page.evaluate(() => window.__executionActionsReport);
    assert.equal(actions.status, 'passed', JSON.stringify(actions)); report.checks.push(...actions.checks.map(name => width + ': ' + name));
    await page.screenshot({ path: path.join(output, 'action-confirmed-' + width + '.png') });
    await page.evaluate(() => {
      const mock = window.__shareMock = { copied: [], saved: [], failCopy: false, cancelSave: false };
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => {
        if (mock.failCopy) throw Error('synthetic clipboard error'); mock.copied.push(text);
      } } });
      const original = window.__TAURI_INTERNALS__.invoke;
      const invoke = async (command, args) => {
        if (command === 'plugin:dialog|save') return mock.cancelSave ? null : 'D:/synthetic/session-share.md';
        if (command === 'export_session_markdown') { mock.saved.push(args); return undefined; }
        return original(command, args);
      };
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
    });
    const choose = async label => {
      await page.getByRole('button', { name: '分享会话', exact: true }).click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
    await check(width + ': 分享菜单复制完整高价值Markdown，文件导出使用相同内容与明确保存目标', async () => {
      assert.equal(await page.getByRole('button', { name: '复制会话信息', exact: true }).count(), 0);
      await choose('复制摘要（Markdown）'); await page.waitForFunction(() => window.__shareMock.copied.length === 1);
      const content = await page.evaluate(() => window.__shareMock.copied[0]);
      assert.match(content, /# 会话分享：[\s\S]*用户需求[\s\S]*Agent 结论[\s\S]*执行记录与代码变更/);
      assert.match(content, /已收到回答/); assert.doesNotMatch(content, /合成思考摘要/);
      await page.getByText('Markdown 已复制到剪贴板', { exact: true }).waitFor();
      await choose('导出摘要（Markdown）'); await page.waitForFunction(() => window.__shareMock.saved.length === 1);
      const saved = await page.evaluate(() => window.__shareMock.saved[0]);
      assert.equal(saved.path, 'D:/synthetic/session-share.md'); assert.match(saved.content, /# 会话分享/);
    });
    await check(width + ': 敏感内容在任何复制保存前拦截，支持取消、脱敏和明确确认原文', async () => {
      await page.evaluate(() => {
        const state = window.__interaction.read(), session = state.sessions.work.find(item => item.id === state.sessionId);
        const messages = [...session.messages]; const index = messages.findLastIndex(message => ['agent', 'text', 'done'].includes(message.t));
        messages[index] = { ...messages[index], text: '合成敏感示例 sk-test-fixture-1234567890 password="fixture value" 192.168.12.34' };
        window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: session.id, patch: { messages } } });
      });
      await choose('复制摘要（Markdown）');
      const modal = page.getByRole('dialog', { name: '检测到可能包含敏感信息', exact: true });
      await modal.waitFor(); assert.equal(await page.evaluate(() => window.__shareMock.copied.length), 1);
      assert.doesNotMatch(await modal.innerText(), /192\.168\.12\.34|fixture value|sk-test-fixture/);
      await modal.getByRole('button', { name: '取消', exact: true }).click(); assert.equal(await page.evaluate(() => window.__shareMock.copied.length), 1);
      await choose('导出摘要（Markdown）'); await modal.waitFor();
      await page.screenshot({ path: path.join(output, 'share-privacy-' + width + '.png') });
      await modal.getByRole('button', { name: '脱敏后导出', exact: true }).click(); await page.waitForFunction(() => window.__shareMock.saved.length === 2);
      assert.doesNotMatch(await page.evaluate(() => window.__shareMock.saved.at(-1).content), /192\.168\.12\.34|fixture value|sk-test-fixture/);
      await choose('复制摘要（Markdown）'); await modal.waitFor(); await modal.getByRole('button', { name: '仍导出原文', exact: true }).click();
      await page.waitForFunction(() => window.__shareMock.copied.length === 2);
      assert.match(await page.evaluate(() => window.__shareMock.copied.at(-1)), /192\.168\.12\.34/);
      await choose('复制摘要（Markdown）'); await modal.waitFor();
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }));
      await modal.waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => window.__shareMock.copied.length), 2);
    });
    await check(width + ': 保存取消无写入，复制失败有反馈，键盘菜单与125%缩放可用', async () => {
      await page.evaluate(() => { window.__shareMock.cancelSave = true; });
      await choose('导出摘要（Markdown）');
      await page.getByRole('button', { name: '分享会话', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__shareMock.saved.length), 2);
      await page.evaluate(() => { window.__shareMock.failCopy = true; });
      await choose('复制摘要（Markdown）');
      await page.getByText('复制失败，请重试或导出本地文件', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__shareMock.copied.length), 2);
      await page.evaluate(() => { window.__shareMock.failCopy = false; });
      if (width === 1440) await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; });
      const trigger = page.getByRole('button', { name: '分享会话', exact: true });
      await trigger.focus(); await trigger.press('Enter');
      await page.getByRole('menuitem', { name: '复制摘要（Markdown）', exact: true }).waitFor();
      await page.screenshot({ path: path.join(output, 'share-menu-' + width + '.png') });
      await page.keyboard.press('Escape'); await choose('复制摘要（Markdown）');
      await page.waitForFunction(() => window.__shareMock.copied.length === 3);
      const toast = await page.locator('#toast').boundingBox();
      assert.ok(toast.x > width / 2 && toast.x + toast.width <= width && toast.y > 750, JSON.stringify(toast));
    });
    await context.close();
  }
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); console.error(report.error); process.exitCode = 1; }
finally {
  if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
