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
const output = path.resolve(process.env.CODEGHOST_STORAGE_RECOVERY_OUTPUT
  ?? path.join(environment.repositoryRoot, '.dgb-local/storage-recovery-browser'));
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], external: [],
  boundary: '实际React告警与存储队列，合成IPC故障；Windows文件占用由原生测试另验' };
let server, browser, context, page;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false,
    cacheDir: path.join(output, 'vite-cache'), plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/storage-recovery', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/storage-recovery',
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/storage-recovery.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    const faults = new Map();
    const invoke = async (command, args) => {
      const error = faults.get(args?.key);
      if (error && command.startsWith('persistent_kv_')) throw new Error(error);
      return original(command, args);
    };
    window.__storageFaults = faults;
    window.__TAURI_INTERNALS__.invoke = invoke;
    window.__TAURI__.core.invoke = invoke;
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/storage-recovery`);
  await page.waitForFunction(() => window.__storageRecovery);
  const key = 'codeghost.storage-recovery-browser';
  await page.evaluate(key => {
    window.__storageFaults.set(key, 'STORAGE_FILE_BUSY');
    window.__storageRecovery.persistentSetItem(key, 'first');
  }, key);
  await page.waitForTimeout(250);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.evaluate(key => window.__storageFaults.delete(key), key);
  await page.waitForFunction(key => window.__interactionBackend.disk.get(key) === 'first', key);
  await page.evaluate(() => window.__storageRecovery.flushPersistentKv());
  assert.equal(await page.getByRole('alert').count(), 0);
  report.checks.push('短暂占用自动恢复且不闪烁告警，flush在落盘后成功');
  await page.screenshot({ path: path.join(output, 'transient-recovered.png') });

  await page.evaluate(key => {
    window.__storageFaults.set(key, 'STORAGE_FILE_BUSY');
    window.__storageRecovery.persistentSetItem(key, 'unsaved');
  }, key);
  const alert = page.getByRole('alert');
  await alert.waitFor({ timeout: 12_000 });
  assert.match(await alert.innerText(), /自动保存尚未完成/);
  assert.equal(await page.evaluate(key => window.__interactionBackend.disk.get(key), key), 'first');
  assert.equal(await page.evaluate(key => window.__storageRecovery.persistentGetItem(key), key), 'unsaved');
  await page.screenshot({ path: path.join(output, 'persistent-unsaved.png') });
  report.checks.push('持续占用有限恢复后明确未落盘，原记录和内存新内容均保留');
  await page.evaluate(key => window.__storageFaults.delete(key), key);
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await alert.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(key => window.__interactionBackend.disk.get(key), key), 'unsaved');
  report.checks.push('手动重试成功后真实告警组件自动消失');

  await page.evaluate(async key => {
    window.__storageFaults.set(key, 'STORAGE_FILE_BUSY');
    await window.__storageRecovery.readPersistentItem(key).catch(() => undefined);
  }, key);
  assert.equal(await alert.count(), 0);
  await page.evaluate(key => window.__storageFaults.delete(key), key);
  await page.waitForTimeout(650);
  assert.equal(await alert.count(), 0);
  report.checks.push('读取短暂占用后台自动恢复，不暴露瞬时告警');
  await page.evaluate(async key => {
    window.__storageFaults.set(key, 'STORAGE_FILE_BUSY');
    await window.__storageRecovery.readPersistentItem(key).catch(() => undefined);
  }, key);
  await alert.waitFor({ timeout: 12_000 });
  await page.evaluate(key => window.__storageFaults.delete(key), key);
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await alert.waitFor({ state: 'detached' });
  report.checks.push('读取告警可就地重试并清除，映射后的旧错误不残留');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack ?? error); process.exitCode = 1;
  await page?.screenshot({ path: path.join(output, 'failed.png') }).catch(() => undefined);
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
