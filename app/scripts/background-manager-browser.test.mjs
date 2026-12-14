import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_BACKGROUND_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/background-runtime-20261110/browser'));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实管理/更新/终端组件；桌面Chrome；内存IPC，不运行外部服务或付费模型', checks: [], errors: [], blocked: [] };
let server, browser, context, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
const capture = name => page.screenshot({ path: path.join(output, name + '.png'), fullPage: true });
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    cacheDir: path.join(output, 'vite-cache'), plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/background-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/background-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/background-manager.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) { return route.continue(); }
    report.blocked.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    const mock = { processes: new Map(), calls: [], next: 1, failStatus: false, failStop: false, holdStop: false, failTaskStop: false,
      taskStops: 0, failInstall: true, installs: 0, read: false, startExited: false };
    window.__backgroundMock = mock;
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
      mock.calls.push(command);
      if (command === 'start_process') {
        const id = 'process-' + mock.next++;
        const value = { id, pid: mock.next + 1000, running: !mock.startExited, exit_code: mock.startExited ? 0 : null,
          stdout: '服务日志 <script>不可执行</script>\n', stderr: '', pty: args.pty, rows: 24, cols: 80 };
        mock.processes.set(id, value); return { ...value };
      }
      if (command === 'process_status_summaries') {
        if (mock.failStatus) { throw new Error('模拟IPC断开'); }
        return args.processIds.map(id => { const value = mock.processes.get(id); return { id, pid: value.pid, running: value.running, exit_code: value.exit_code }; });
      }
      if (command === 'process_status') { return { ...mock.processes.get(args.processId) }; }
      if (command === 'stop_process') {
        if (mock.failStop) { throw new Error('模拟停止失败'); }
        if (mock.holdStop) { await new Promise(resolve => { mock.releaseStop = resolve; }); }
        const value = mock.processes.get(args.processId); value.running = false; value.exit_code = 0; return { ...value };
      }
      if (command === 'codeghost_update_capability') { return { supported: true, reason: '' }; }
      if (command === 'download_codeghost_update') { return { version: '99.0.0.999', sha256: 'a'.repeat(64), bytes: 100 }; }
      if (command === 'install_codeghost_update') { mock.installs++; if (mock.failInstall) { throw new Error('模拟助手未就绪'); } return; }
      if (command === 'plugin:http|fetch') { mock.read = false; return 5; }
      if (command === 'plugin:http|fetch_send') { return { status: 200, statusText: 'OK', url: 'https://modelghost.cn/api/public/client-config/codeghost', headers: [['content-type', 'application/json']], rid: 6 }; }
      if (command === 'plugin:http|fetch_read_body') {
        if (mock.read) { return [1]; } mock.read = true;
        const data = { product: 'codeghost', docs_url: 'https://modelghost.cn/codeghost-docs.html', changelog_url: 'https://modelghost.cn/changelog.html', support_url: 'https://modelghost.cn/contact.html', privacy_url: 'https://modelghost.cn/privacy.html',
          release: { channel: 'preview', version: '99.0.0.999', published: true, download_url: 'https://modelghost.cn/downloads/CodeGhost.exe', sha256: 'a'.repeat(64), format: 'portable-exe', signed: false, released_at: '2026-11-10T00:00:00Z' } };
        return [...new TextEncoder().encode(JSON.stringify({ code: 0, data })), 0];
      }
      if (command.startsWith('plugin:http|fetch_cancel')) { return; }
      return original(command, args);
    };
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/background-preview');
  await page.waitForFunction(() => Boolean(window.__backgroundView));
  await page.evaluate(() => window.__backgroundView.ready());
  const about = page.getByRole('region', { name: '官网版本更新' });
  const manager = page.getByRole('dialog', { name: '后台运行', exact: true });
  const open = () => page.getByRole('button', { name: '后台运行管理', exact: true }).click();
  const close = () => manager.getByRole('button', { name: '关闭后台运行管理' }).click();

  await check('无真实任务时，陈旧sending/run不阻塞更新且后台入口常驻', async () => {
    await about.getByRole('button', { name: '更新并重启', exact: true }).waitFor();
    assert.equal(await about.getByRole('button', { name: '更新并重启', exact: true }).isEnabled(), true);
    await open(); await manager.getByText('当前没有运行中的任务。', { exact: false }).waitFor();
    await capture('empty-desktop'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '后台运行管理' }).waitFor();
    assert.equal(await page.getByLabel('工作输入').inputValue(), '当前工作草稿');
  });
  await check('更新入口直达管理，停止请求需等待执行器安全收尾', async () => {
    const id = await page.evaluate(() => window.__backgroundView.work('conversation', '后台开发任务'));
    assert.equal(await about.getByRole('button', { name: '更新并重启', exact: true }).isDisabled(), true);
    await about.getByRole('button', { name: '查看并管理后台运行' }).click();
    await manager.getByText('后台开发任务', { exact: true }).waitFor();
    await manager.getByRole('button', { name: '停止任务' }).click();
    await manager.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__backgroundMock.taskStops), 0);
    await manager.getByRole('button', { name: '查看会话' }).click();
    await open(); await manager.getByRole('button', { name: '停止任务' }).click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.getByRole('button', { name: '等待收尾' }).waitFor();
    assert.equal(await about.getByRole('button', { name: '更新并重启', exact: true }).isDisabled(), true);
    await page.evaluate(id => window.__backgroundView.finish(id), id);
    await close(); assert.equal(await about.getByRole('button', { name: '更新并重启', exact: true }).isEnabled(), true);
  });
  await check('进程自然退出自动释放更新阻塞，无需打开终端输出', async () => {
    const id = await page.evaluate(async () => (await window.__backgroundView.start()).id);
    await page.evaluate(id => { window.__backgroundMock.processes.get(id).running = false; window.dispatchEvent(new Event('focus')); }, id);
    await page.waitForFunction(() => document.querySelector('.background-trigger b').textContent === '0');
    assert.equal(await page.evaluate(() => window.__backgroundMock.calls.filter(name => name === 'process_status').length), 0);
    await open();
    assert.equal(await manager.locator('.background-history').getAttribute('open'), null);
    await manager.locator('.background-history > summary').click();
    await manager.locator('.background-process').getByText('已退出', { exact: true }).waitFor(); await close();
  });
  await check('后台服务可定位命令/工作区/PID、查看纯文本输出并确认停止', async () => {
    await page.evaluate(() => window.__backgroundView.start(true));
    await page.getByRole('button', { name: '查看后台更新' }).click();
    await page.getByRole('region', { name: '后台更新详情' }).getByRole('button', { name: '查看并管理后台运行' }).click();
    const row = manager.locator('.background-process').filter({ hasText: '运行中' });
    await row.getByText('server.mjs', { exact: true }).waitFor();
    assert.equal(await row.locator('.background-process-details').count(), 0);
    await row.getByRole('button', { name: '进程详情', exact: true }).click();
    const details = row.locator('.background-process-details');
    assert.match(await details.textContent(), /node server.mjs/);
    assert.match(await details.textContent(), /PID/);
    assert.match(await details.textContent(), /交互终端/);
    assert.ok((await details.textContent()).includes('D:/fixture'));
    await row.getByRole('button', { name: '查看输出' }).click();
    await row.getByLabel('终端输出', { exact: true }).waitFor();
    assert.match(await row.textContent(), /不可执行/);
    const terminal = row.getByRole('region', { name: '交互终端', exact: true });
    await terminal.getByRole('button', { name: '断开查看', exact: true }).click();
    await terminal.getByText('连接已断开', { exact: true }).waitFor();
    assert.ok(await terminal.getByRole('button', { name: '刷新输出', exact: true }).isDisabled());
    await terminal.getByRole('button', { name: '重新连接', exact: true }).click();
    await terminal.getByText('运行中', { exact: true }).waitFor();
    await terminal.getByRole('button', { name: '刷新输出', exact: true }).click();
    const meta = terminal.locator('.help-details').filter({ hasText: '终端信息' });
    assert.equal(await meta.locator('.help-details-content').isVisible(), false);
    await meta.locator('summary').click();
    assert.match(await meta.innerText(), /PTY.*PID/s);
    await row.getByRole('button', { name: '收起输出' }).click();
    await page.evaluate(() => { window.__backgroundMock.failStop = true; });
    await row.getByRole('button', { name: '停止进程' }).click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.getByRole('alert').filter({ hasText: '模拟停止失败' }).waitFor();
    await page.evaluate(() => { window.__backgroundMock.failStop = false; window.__backgroundMock.holdStop = true; });
    await manager.getByRole('button', { name: '确认停止', exact: true }).evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(() => Boolean(window.__backgroundMock.releaseStop));
    assert.equal(await manager.getByRole('button', { name: '正在停止…' }).isDisabled(), true);
    await page.evaluate(() => { window.__backgroundMock.holdStop = false; window.__backgroundMock.releaseStop(); });
    await row.getByRole('button', { name: '停止进程' }).waitFor({ state: 'detached' });
    await capture('processes-desktop'); await close();
  });
  await check('核验失败不冒充退出，刷新可恢复并阻止盲目安装', async () => {
    const id = await page.evaluate(async () => { const process = await window.__backgroundView.start(); window.__backgroundMock.failStatus = true; return process.id; });
    await open(); await manager.getByRole('alert').filter({ hasText: '核验失败' }).waitFor();
    assert.equal(await about.getByRole('button', { name: '更新并重启', exact: true }).isDisabled(), true);
    await capture('status-error');
    await page.evaluate(id => { window.__backgroundMock.failStatus = false; window.__backgroundMock.processes.get(id).running = false; }, id);
    await manager.getByRole('button', { name: '刷新状态' }).click();
    await manager.getByRole('alert').waitFor({ state: 'detached' }); await close();
  });
  await check('各类实际任务可管理，停止失败可重试且陈旧会话不会误跳转', async () => {
    const ids = await page.evaluate(() => ['generation', 'scheduled', 'process-start'].map(kind => window.__backgroundView.work(kind, kind, 'missing-session', '')));
    await open(); await manager.getByRole('button', { name: '查看会话' }).first().click();
    await manager.getByRole('alert').filter({ hasText: '会话尚在准备' }).waitFor();
    await page.evaluate(() => { window.__backgroundMock.failTaskStop = true; });
    await manager.getByRole('button', { name: '停止任务' }).first().click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.getByRole('alert').filter({ hasText: '模拟任务停止失败' }).waitFor();
    await page.evaluate(() => { window.__backgroundMock.failTaskStop = false; });
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.getByRole('button', { name: '等待收尾' }).waitFor();
    await page.evaluate(ids => ids.forEach(id => window.__backgroundView.finish(id)), ids);
    await close();
  });
  await check('长命令只显示短名称，四项图标独立且详情可撤回展示', async () => {
    const id = await page.evaluate(async () => (await window.__backgroundView.startCommand('D:/Workspaces/My-projects/ModelTest/python-embed/python.exe', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], 'D:/Workspaces/My-projects/ModelTest')).id);
    await open();
    const row = manager.locator('.background-process[data-state="running"]');
    await row.getByText('http.server', { exact: true }).waitFor();
    assert.ok(!(await row.innerText()).includes('python-embed'));
    assert.ok(!(await row.innerText()).includes('PID'));
    const icons = await row.locator('.background-actions button svg').evaluateAll(elements => elements.map(element => element.innerHTML));
    assert.equal(icons.length, 4); assert.equal(new Set(icons).size, 4);
    const detailButton = row.getByRole('button', { name: '进程详情', exact: true });
    await detailButton.focus();
    await page.getByRole('tooltip').filter({ hasText: '进程详情' }).waitFor();
    await detailButton.click();
    await row.getByText('D:/Workspaces/My-projects/ModelTest/python-embed/python.exe -m http.server 8765 --bind 127.0.0.1', { exact: true }).waitFor();
    await row.getByRole('button', { name: '收起进程详情', exact: true }).click();
    assert.equal(await row.locator('.background-process-details').count(), 0);
    await row.getByRole('button', { name: '查看输出', exact: true }).click();
    const terminal = row.getByRole('region', { name: '交互终端', exact: true });
    await terminal.locator('.help-details').filter({ hasText: '终端信息' }).locator('summary').click();
    await terminal.getByText('托管进程', { exact: false }).waitFor();
    await row.getByRole('button', { name: '收起输出', exact: true }).click();
    for (const variant of [{ theme: 'dark', width: 1440, height: 960, zoom: 1 }, { theme: 'light', width: 1100, height: 760, zoom: 1 }, { theme: 'dark', width: 1440, height: 960, zoom: 1.25 }]) {
      await page.setViewportSize({ width: variant.width, height: variant.height });
      await page.evaluate(({ theme, zoom }) => { document.getElementById('app').dataset.theme = theme; document.documentElement.style.zoom = String(zoom); }, variant);
      const bounds = await manager.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= variant.width + 2 && bounds.y + bounds.height <= variant.height + 2);
      assert.ok(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 2));
      await capture('compact-process-' + variant.theme + '-' + variant.zoom);
    }
    await page.evaluate(async id => { document.documentElement.style.zoom = '1'; window.__backgroundMock.processes.get(id).running = false; await window.__backgroundView.refresh(); }, id);
    await close();
  });
  await check('退出记录有界说明，桌面小窗口/浅色继承且焦点可返回', async () => {
    await page.evaluate(async () => { window.__backgroundMock.startExited = true; for (let index = 0; index < 21; index++) { await window.__backgroundView.start(); } });
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.locator('#app').evaluate(element => { element.dataset.theme = 'light'; });
    await open();
    assert.equal(await manager.locator('.background-history').getAttribute('open'), null);
    await manager.locator('.background-history > summary').click();
    await manager.getByText('仅展示最近 20 个', { exact: false }).waitFor();
    assert.equal(await manager.locator('.background-history .background-process').count(), 20);
    const bounds = await manager.boundingBox(); assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1100 && bounds.y + bounds.height <= 760);
    assert.equal(await manager.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(255, 255, 255)');
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    await capture('small-desktop-light'); await page.keyboard.press('Escape');
    await page.locator('#app').evaluate(element => { element.dataset.theme = 'dark'; });
    await open(); await page.locator('.background-overlay').click({ position: { x: 2, y: 2 } });
    await manager.waitFor({ state: 'detached' });
  });
  await check('安装失败释放执行互斥，成功交接更新后禁止新任务', async () => {
    await page.getByRole('button', { name: '查看后台更新' }).click();
    const notice = page.getByRole('region', { name: '后台更新详情' });
    await notice.getByRole('button', { name: '更新并重启', exact: true }).click();
    await about.getByRole('alert').filter({ hasText: '模拟助手未就绪' }).waitFor();
    assert.equal(await page.evaluate(() => window.__backgroundView.idle().updating), false);
    await page.evaluate(async () => { window.__backgroundMock.failInstall = false; await window.__backgroundView.ready(); });
    await about.getByRole('button', { name: '更新并重启', exact: true }).click();
    await page.waitForFunction(() => window.__backgroundMock.installs === 2);
    assert.equal(await page.evaluate(() => window.__backgroundView.idle().updating), true);
    assert.match(await page.evaluate(() => { try { window.__backgroundView.work('conversation', '拒绝新任务'); return ''; } catch (error) { return error.message; } }), /更新重启/);
    assert.equal(await page.getByLabel('工作输入').inputValue(), '当前工作草稿');
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.blocked, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  if (page) { await capture('failure').catch(() => undefined); }
} finally {
  if (page) { await writeFile(path.join(output, 'v8-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage())); }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
  console.log(JSON.stringify({ status: report.status, checks: report.checks.length, failure: report.failure, output }, null, 2));
}
