import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_UPDATE_BROWSER_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'about-update-20261102', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '实际设置弹窗，桌面浏览器和合成原生IPC；不执行真实包替换', checks: [], errors: [], external: [], screenshots: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
const capture = async name => { await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png'); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, plugins: [tailwindcss(), react()], appType: 'custom',
    cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true,
      watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/app-update-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/app-update-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/app-update.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(() => {
    const disk = new Map(); const callbacks = new Map(); let next = 1; let read = false;
    const fixture = { calls: [], callbacks, disk, failStorage: false, version: '99.0.0.999', supported: true, failCheck: false, failDownload: false, failInstall: false, holdCheck: false, finishCheck: undefined, hold: false, finish: undefined, cancelled: false };
    window.__updateIpc = fixture;
    const emit = progress => { for (const value of callbacks.values()) if (value.event === 'codeghost://update-progress') value.handler({ event: value.event, id: 1, payload: progress }); };
    fixture.progress = emit;
    const invoke = async (command, args = {}) => {
      fixture.calls.push({ command, args });
      if (fixture.failStorage && ['persistent_kv_compare_exchange', 'persistent_kv_set'].includes(command) && args.key === 'codeghost.endpoint-stats.v1') throw 'Access is denied. (os error 5)';
      if (command === 'persistent_kv_migrate_secrets') return null;
      if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
      if (command === 'persistent_kv_set') { disk.set(args.key, args.value); return null; }
      if (command === 'persistent_kv_compare_exchange') {
        const current = disk.get(args.key) ?? null;
        if (current !== args.expected) return { swapped: false, currentValue: current };
        if (args.value === null) disk.delete(args.key); else disk.set(args.key, args.value);
        return { swapped: true, currentValue: args.value };
      }
      if (command === 'persistent_kv_remove') return null;
      if (command === 'list_project_skills' || command === 'mcp_list_servers') return [];
      if (command === 'plugin:event|listen') { callbacks.set(args.handler, { event: args.event, handler: window.__callbacks.get(args.handler) }); return args.handler; }
      if (command === 'plugin:event|unlisten') { callbacks.delete(args.eventId); return null; }
      if (command === 'plugin:http|fetch') { if (fixture.failCheck) throw '连接超时'; if (fixture.holdCheck) await new Promise(resolve => { fixture.finishCheck = resolve; }); read = false; return 7; }
      if (command === 'plugin:http|fetch_send') return { status: 200, statusText: 'OK', url: 'https://modelghost.cn/api/public/client-config/codeghost', headers: [['content-type', 'application/json']], rid: 8 };
      if (command === 'plugin:http|fetch_read_body') {
        if (read) return [1]; read = true;
        const body = { code: 0, data: { product: 'codeghost', docs_url: 'https://modelghost.cn/codeghost-docs.html', changelog_url: 'https://modelghost.cn/changelog.html', support_url: 'https://modelghost.cn/contact.html', privacy_url: 'https://modelghost.cn/privacy.html',
          release: { channel: 'preview', version: fixture.version, published: true, download_url: 'https://modelghost.cn/downloads/CodeGhost.exe', sha256: 'a'.repeat(64), format: 'portable-exe', signed: false, released_at: '2026-11-02T00:00:00Z' } } };
        if (fixture.proof) body.data.release.manifest_signature = fixture.proof;
        return [...new TextEncoder().encode(JSON.stringify(body)), 0];
      }
      if (command.startsWith('plugin:http|fetch_cancel')) return null;
      if (command === 'codeghost_update_capability') return { supported: fixture.supported, reason: '开发版不支持自动替换，请使用官网单文件免安装包。' };
      if (command === 'download_codeghost_update') {
        fixture.cancelled = false;
        if (fixture.failDownload) throw 'SHA-256 校验失败';
        if (fixture.hold) await new Promise(resolve => { fixture.finish = resolve; });
        if (fixture.cancelled) throw '下载已取消';
        emit({ phase: 'verifying', sha256: 'a'.repeat(64), received: 62_000_000, total: 62_000_000 });
        return { version: fixture.version, sha256: 'a'.repeat(64), bytes: 62_000_000, verifiedCommit: fixture.proof?.source_commit };
      }
      if (command === 'cancel_codeghost_update') { fixture.cancelled = true; fixture.finish?.(); return null; }
      if (command === 'install_codeghost_update') { if (fixture.failInstall) throw '更新助手未就绪'; return null; }
      return null;
    };
    window.__callbacks = new Map();
    window.__TAURI_INTERNALS__ = { invoke, transformCallback: callback => { const id = next++; window.__callbacks.set(id, callback); return id; }, unregisterCallback: id => window.__callbacks.delete(id), metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } };
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  page.on('dialog', dialog => { report.errors.push('unexpected dialog: '+dialog.message()); void dialog.dismiss(); });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/app-update-preview'); await page.locator('#settings-tab-about').click();
  const region = page.getByRole('region', { name: '版本与更新' });
  await check('关于页自动检查官网最新四段版本，并直接提供下载', async () => {
    await region.getByRole('button', { name: '下载更新', exact: true }).waitFor();
    assert.match(await region.textContent(), /v99.0.0.999/);
    await region.locator('.about-logo img').evaluate(image => image.decode());
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'download_codeghost_update').length), 0);
    await capture('available-desktop');
  });
  await check('检查更新位于版本标题右侧，桌面尺寸与浅深主题均可见', async () => {
    assert.equal(await region.getByRole('button', { name: '检查更新', exact: true }).count(), 1);
    for (const viewport of [{ width: 1440, height: 960 }, { width: 1280, height: 800 }, { width: 1024, height: 720 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      const button = await region.locator('.about-hero').getByRole('button', { name: '检查更新', exact: true }).boundingBox();
      const product = await region.locator('.about-product').boundingBox();
      const metadata = await region.locator('.about-release-timeline').boundingBox();
      assert.ok(button && product && metadata);
      assert.ok(button.x >= product.x + product.width - 1);
      assert.ok(button.x >= 0 && button.x + button.width <= viewport.width && button.y >= 0 && button.y + button.height <= viewport.height);
      assert.ok(button.y < metadata.y);
      assert.equal(await region.locator('.about-check-update').evaluate(control => getComputedStyle(control).borderTopWidth), '1px');
      await capture('header-' + viewport.width);
    }
    await page.locator('#app').evaluate(host => { host.dataset.theme = 'light'; }); await capture('header-light');
    await page.locator('#app').evaluate(host => { host.dataset.theme = 'minimal'; }); await capture('header-minimal');
    await page.locator('#app').evaluate(host => { host.dataset.theme = 'dark'; });
    for (const scale of ['1.25', '1.5']) {
      await page.locator('html').evaluate((documentRoot, zoom) => { documentRoot.style.zoom = zoom; }, scale);
      const button = await region.locator('.about-check-update').boundingBox();
      assert.ok(button && button.x >= 0 && button.x + button.width <= 1920 && button.y >= 0 && button.y + button.height <= 1080);
      await capture('header-css-zoom-' + scale.replace('.', '-'));
    }
    await page.locator('html').evaluate(documentRoot => { documentRoot.style.zoom = ''; });
    await page.locator('#app').evaluate(host => { host.dataset.theme = 'dark'; }); await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('重复检查期间禁用顶部按钮，不并发请求官网', async () => {
    await page.evaluate(() => { window.__updateIpc.holdCheck = true; });
    await region.getByRole('button', { name: '检查更新', exact: true }).focus();
    await region.getByRole('button', { name: '检查更新', exact: true }).press('Enter');
    await page.waitForFunction(() => !!window.__updateIpc.finishCheck);
    assert.equal(await region.getByRole('button', { name: '检查中…', exact: true }).isDisabled(), true);
    const requests = await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'plugin:http|fetch').length);
    await page.evaluate(() => window.__updateView.check());
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'plugin:http|fetch').length), requests);
    await page.evaluate(() => { window.__updateIpc.holdCheck = false; window.__updateIpc.finishCheck(); });
    await region.getByRole('button', { name: '下载更新', exact: true }).waitFor();
  });
  await check('下载展示进度，取消后不安装且可重试', async () => {
    await page.evaluate(() => { window.__updateIpc.hold = true; });
    await region.getByRole('button', { name: '下载更新', exact: true }).click();
    await region.getByRole('button', { name: '取消下载' }).waitFor();
    assert.equal(await region.getByRole('button', { name: '检查更新', exact: true }).isDisabled(), true);
    await page.waitForFunction(() => !!window.__updateIpc.finish);
    await page.evaluate(() => window.__updateIpc.progress({ phase: 'downloading', sha256: 'a'.repeat(64), received: 31_000_000, total: 62_000_000 }));
    assert.equal(await region.getByRole('progressbar').getAttribute('value'), '50'); await capture('download-progress');
    await region.getByRole('button', { name: '取消下载' }).click(); await region.getByRole('button', { name: '下载更新', exact: true }).waitFor();
    assert.match(await region.textContent(), /取消/);
  });
  await check('校验失败不提供重启，用户可以重新下载', async () => {
    await page.evaluate(() => { window.__updateIpc.hold = false; window.__updateIpc.failDownload = true; });
    await region.getByRole('button', { name: '下载更新', exact: true }).click(); await region.getByRole('alert').waitFor();
    assert.match(await region.getByRole('alert').textContent(), /校验失败/);
    assert.equal(await region.getByRole('button', { name: '更新并重启', exact: true }).count(), 0);
  });
  await check('校验完成保留SHA与稍后安装入口，活动任务拦截，不弹重复确认', async () => {
    await page.evaluate(() => { window.__updateIpc.failDownload = false; }); await region.getByRole('button', { name: '下载更新', exact: true }).click();
    await region.getByRole('button', { name: '更新并重启', exact: true }).waitFor();
    const downloads = await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'download_codeghost_update').length);
    await page.locator('#settings-tab-general').click(); await page.locator('#settings-tab-about').click();
    await region.getByRole('button', { name: '更新并重启', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'download_codeghost_update').length), downloads);
    await page.evaluate(() => window.__updateView.active(true));
    assert.equal(await region.getByRole('button', { name: '更新并重启', exact: true }).isDisabled(), true);
    await page.evaluate(() => window.__updateView.active(false));
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'install_codeghost_update').length), 0);
    assert.equal(await region.getByRole('group', { name: '确认重启更新' }).count(), 0);
    await capture('ready-desktop'); await page.setViewportSize({ width: 1100, height: 760 }); await capture('ready-small-desktop');
    const bounds = await region.boundingBox(); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 1100);
    assert.equal(await region.getByRole('button', { name: '更新并重启', exact: true }).count(), 1);
  });
  await check('只在收到原生验签回执后显示源码，Windows 签名状态单列', async () => {
    await page.evaluate(async () => {
      await window.__updateView.discard();
      window.__updateIpc.proof = { signature: 'b'.repeat(128), source_commit: 'c'.repeat(40), target: 'windows-x86_64' };
      await window.__updateView.check();
    });
    await region.getByRole('button', { name: '产品与更新说明' }).click();
    await region.getByText(/下载时将核对发布清单签名/).waitFor();
    assert.doesNotMatch(await region.textContent(), /已通过独立验签/);
    await region.getByRole('button', { name: '下载更新', exact: true }).click();
    await region.getByText(/发布清单已通过独立验签/).waitFor();
    assert.match(await region.textContent(), /cccccccccccc.*未使用 Windows 代码签名/);
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.findLast(call => call.command === 'download_codeghost_update').args.input.manifestSignature), 'b'.repeat(128));
    await page.evaluate(() => { delete window.__updateIpc.proof; });
  });
  await check('网络失败不冒充最新，已最新与开发版均不错误提供更新', async () => {
    await page.evaluate(() => window.__updateView.discard());
    await page.evaluate(() => { window.__updateIpc.failCheck = true; }); await region.getByRole('button', { name: '检查更新' }).click(); await region.getByRole('alert').waitFor();
    assert.match(await region.getByRole('alert').textContent(), /超时/);
    await page.evaluate(() => { window.__updateIpc.failCheck = false; window.__updateIpc.version = '0.0.0.1'; });
    await region.getByRole('button', { name: '检查更新' }).click(); await page.waitForFunction(() => window.__updateView.snapshot().status === 'current');
    assert.match(await region.textContent(), /已是最新/);
    await page.evaluate(() => { window.__updateIpc.version = '99.0.0.999'; window.__updateIpc.supported = false; });
    await region.getByRole('button', { name: '检查更新' }).click(); await page.waitForFunction(() => window.__updateView.snapshot().status === 'available');
    assert.match(await region.textContent(), /开发版不支持/); assert.equal(await region.getByRole('button', { name: '下载更新', exact: true }).count(), 0);
  });
  await check('助手未就绪明确提示当前程序仍运行，允许重新下载', async () => {
    await page.evaluate(() => { window.__updateIpc.supported = true; }); await region.getByRole('button', { name: '检查更新' }).click();
    await page.evaluate(() => { window.__updateIpc.failInstall = true; });
    await region.getByRole('button', { name: '下载更新', exact: true }).click(); await region.getByRole('button', { name: '更新并重启', exact: true }).click();
    await region.getByRole('alert').waitFor();
    assert.match(await region.textContent(), /当前程序保持运行/);
    assert.match(await region.getByRole('alert').textContent(), /更新助手未就绪/);
    assert.equal(await region.getByRole('button', { name: '下载更新', exact: true }).isEnabled(), true);
    await capture('helper-failure');
  });
  await check('未保存时不退出并保留包，重试一次直接保存并安装', async () => {
    await page.evaluate(async () => { window.__updateIpc.failInstall = false; window.__updateIpc.failStorage = true; await window.__updateView.stageUnsaved(); });
    await region.getByRole('button', { name: '下载更新', exact: true }).click();
    const downloads = await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'download_codeghost_update').length);
    const installs = await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'install_codeghost_update').length);
    await region.getByRole('button', { name: '更新并重启', exact: true }).click();
    await region.getByRole('button', { name: '重试保存并更新', exact: true }).waitFor();
    assert.match(await region.getByRole('alert').textContent(), /UPDATE_STORAGE_UNSAVED.*不会退出/);
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'install_codeghost_update').length), installs);
    assert.equal(await page.evaluate(() => window.__updateView.snapshot().status), 'ready');
    await capture('save-failure-retry');
    assert.equal(await region.getByRole('group', { name: '确认重启更新' }).count(), 0);
    assert.equal(await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'download_codeghost_update').length), downloads);
  });
  await check('单击直接调用安装桥，重复点击不重复安装且原子数据落盘一次', async () => {
    await page.evaluate(() => { window.__updateIpc.failStorage = false; window.__updateIpc.failInstall = false; });
    const installs = await page.evaluate(() => window.__updateIpc.calls.filter(call => call.command === 'install_codeghost_update').length);
    await region.getByRole('button', { name: '重试保存并更新', exact: true }).evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(count => window.__updateIpc.calls.filter(call => call.command === 'install_codeghost_update').length === count + 1, installs);
    assert.equal(await page.evaluate(() => window.__updateIpc.disk.get('codeghost.endpoint-stats.v1')), '1');
    assert.match(await region.textContent(), /正在保存并准备更新/);
    assert.equal(await region.getByRole('group', { name: '确认重启更新' }).count(), 0);
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await capture('failed'); throw error; }
finally {
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
