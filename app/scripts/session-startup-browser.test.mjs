import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

function backend({ raw, native, mode, marker }) {
  const key = 'codeghost.sessions';
  const fixture = { disk: new Map(raw === null ? [] : [[key, raw]]), writes: [], pending: [], mode };
  window.__startupBackend = fixture;
  if (raw !== null) { localStorage.setItem(key, raw); }
  localStorage.setItem('codeghost.active-sessions.v1', '{"work":"saved"}');
  if (marker) { fixture.disk.set('codeghost.kv-migrated.sessions', marker); }
  if (mode === 'denied') {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) { throw Error('synthetic-private-payload'); }
      return original.call(this, name);
    };
  }
  if (!native) { return; }
  const invoke = async (command, args) => {
    if (command === 'persistent_kv_get') {
      if (args.key === key && fixture.mode === 'reject') { throw Error('synthetic-private-payload'); }
      if (args.key === key && fixture.mode === 'hang') {
        return new Promise(resolve => fixture.pending.push(resolve));
      }
      return fixture.disk.get(args.key) ?? null;
    }
    if (command === 'persistent_kv_set' || command === 'persistent_kv_remove') {
      fixture.writes.push({ command, ...args });
      if (command === 'persistent_kv_remove') { fixture.disk.delete(args.key); }
      else { fixture.disk.set(args.key, args.value); }
      return null;
    }
    throw Error('未授权的合成IPC:' + command);
  };
  window.__TAURI_INTERNALS__ = { invoke };
  window.__TAURI__ = { core: { invoke } };
}

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_STARTUP_OUTPUT ?? path.join(environment.repositoryRoot,
  '.dgb-local', 'session-startup-20261106', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实AppProvider/重试按钮/StrictMode；合成内存KV，无个人历史或Provider', checks: [], errors: [], external: [] };
const coverage = [];
let server, browser, context, page;
const good = id => ({ id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [{ t: 'text', text: '合成' }] });
const history = id => JSON.stringify({ work: [good(id)] });
const corrupted = JSON.stringify({ work: [good('good'), { ...good('bad'), messages: [null] }] });
const check = async (name, run) => { await run(); report.checks.push(name); };
const closePage = async () => {
  if (!page) { return; }
  coverage.push(...await page.coverage.stopJSCoverage());
  await context.close(); page = undefined;
};
const open = async options => {
  await closePage();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === report.origin) { return route.continue(); }
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(backend, { raw: history('saved'), native: false, mode: 'ready', ...options });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(report.origin + '/startup-preview');
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom', plugins: [react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/startup-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/startup-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/session-startup.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  report.origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  await check('损坏记录阻断工作台，品牌与桌面布局正常，实际重试恢复后新建保留历史', async () => {
    await open({ raw: corrupted });
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByRole('button', { name: '创建合成会话' }).count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('codeghost.sessions')), corrupted);
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 960 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await page.locator('.session-startup img').evaluate(image => image.complete && image.naturalWidth > 0), true);
    }
    await page.screenshot({ path: path.join(output, 'protected-history.png') });
    await page.evaluate(raw => localStorage.setItem('codeghost.sessions', raw), history('repaired'));
    await page.getByRole('button', { name: '重试读取' }).click();
    await page.getByRole('main', { name: '合成工作台' }).waitFor();
    assert.equal(await page.evaluate(() => window.__startup.read().sessionId), '');
    assert.deepEqual(await page.evaluate(() => window.__startup.issues()), []);
    assert.equal(await page.evaluate(() => localStorage.getItem('codeghost.active-sessions.v1')), null);
    await page.getByRole('button', { name: '创建合成会话' }).click();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.sessions')).work.map(item => item.id)), ['repaired', 'created']);
  });
  await check('存储访问失败可反复手动重试，不泄漏内部错误且不挂载工作台', async () => {
    await open({ mode: 'denied' });
    await page.getByRole('alert').waitFor();
    await page.getByRole('button', { name: '重试读取' }).click();
    assert.match(await page.getByRole('alert').innerText(), /暂时无法读取/);
    assert.ok(!(await page.locator('body').innerText()).includes('synthetic-private-payload'));
    assert.equal(await page.locator('output').count(), 0);
  });
  await check('原生损坏和读取异常保留权威原文且零写入，重试读取新快照', async () => {
    for (const [raw, mode] of [[corrupted, 'ready'], ['{invalid', 'ready'], [history('saved'), 'reject']]) {
      await open({ raw, native: true, mode });
      await page.getByRole('alert').waitFor();
      assert.deepEqual(await page.evaluate(() => window.__startupBackend.writes), []);
      assert.equal(await page.evaluate(() => window.__startupBackend.disk.get('codeghost.sessions')), raw);
      await page.evaluate(raw => { window.__startupBackend.mode = 'ready'; window.__startupBackend.disk.set('codeghost.sessions', raw); }, history('new-native'));
      await page.getByRole('button', { name: '重试读取' }).click();
      await page.getByRole('main', { name: '合成工作台' }).waitFor();
      assert.equal(await page.locator('output').innerText(), 'new-native');
      await page.evaluate(() => window.__startup.flush());
      assert.deepEqual(await page.evaluate(() => JSON.parse(window.__startupBackend.disk.get('codeghost.sessions')).work.map(item => item.id)), ['new-native']);
    }
  });
  await check('原生超时可见且无写入；重试成功后旧Promise迟到不覆写新状态或磁盘', async () => {
    await open({ native: true, mode: 'hang' });
    await page.getByRole('status').waitFor();
    assert.equal(await page.getByRole('button').count(), 0);
    await page.getByRole('alert').waitFor({ timeout: 16_000 });
    assert.match(await page.getByRole('alert').innerText(), /超时/);
    assert.deepEqual(await page.evaluate(() => window.__startupBackend.writes), []);
    await page.screenshot({ path: path.join(output, 'native-timeout.png') });
    await page.evaluate(raw => { window.__startupBackend.mode = 'ready'; window.__startupBackend.disk.set('codeghost.sessions', raw); }, history('retry-wins'));
    await page.getByRole('button', { name: '重试读取' }).click();
    await page.getByRole('main', { name: '合成工作台' }).waitFor();
    await page.evaluate(raw => { for (const finish of window.__startupBackend.pending) { finish(raw); } }, history('stale'));
    await page.getByRole('button', { name: '创建合成会话' }).click();
    await page.evaluate(() => window.__startup.flush());
    assert.deepEqual(await page.evaluate(() => window.__startup.read().sessions.work.map(item => item.id)), ['retry-wins', 'created']);
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.__startupBackend.disk.get('codeghost.sessions')).work.map(item => item.id)), ['retry-wins', 'created']);
  });
  await check('首次空库正常进入空草稿，不写入虚构空历史', async () => {
    for (const native of [false, true]) {
      await open({ native, raw: null });
      await page.getByRole('main', { name: '合成工作台' }).waitFor();
      assert.equal(await page.locator('output').innerText(), '');
      assert.equal(await page.evaluate(() => window.__startup.read().sessionId), '');
      assert.deepEqual(await page.evaluate(() => window.__startupBackend.writes), []);
    }
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1;
  if (page) { await page.screenshot({ path: path.join(output, 'failed.png') }).catch(() => undefined); }
} finally {
  await closePage();
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverage));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close();
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
