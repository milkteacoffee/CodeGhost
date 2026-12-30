import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'web-browser-20261102', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '实际TaskArtifacts和设置行、隔离Chromium、合成原生IPC；非真实Edge/Chrome或桌面验收',
  checks: [], pageErrors: [], consoleErrors: [], expectedStorageWarnings: [], externalRequests: [], screenshots: [], cleanup: {} };
let server, browser, context, page;
const key = 'codeghost.web-preview-browser.v1';
const dialog = () => page.getByRole('dialog', { name: '确认网页浏览器配置', exact: true });
const mainOpen = () => page.getByRole('button', { name: '打开看看', exact: true });
const configure = () => page.getByRole('button', { name: '配置网页浏览器', exact: true });
const launches = () => page.evaluate(() => window.__webIpc.calls.filter(call => ['open_artifact_web', 'open_local_preview_url'].includes(call.command)));
const check = async (name, action) => {
  try { await action(); report.checks.push({ name, status: 'passed' }); }
  catch (error) { report.checks.push({ name, status: 'failed', error: String(error) }); throw error; }
};
const capture = async name => { const filename = name + '.png'; await page.screenshot({ path: path.join(output, filename), fullPage: true }); report.screenshots.push(filename); };
const confirm = async (open = true) => {
  await dialog().getByRole('button', { name: open ? '确认配置并打开' : '确认配置', exact: true }).click();
  await dialog().waitFor({ state: 'hidden' });
};
const scenario = async value => { await page.evaluate(value => window.__browserView.setScenario(value), value); await page.getByText('当前项目：', { exact: false }).waitFor(); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom', plugins: [react()],
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/web-browser-preview', async (_request, response, next) => {
    try {
      const html = await server.transformIndexHtml('/web-browser-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app" data-theme="dark"><div id="root"></div></div><script type="module" src="/src/__tests__/web-browser.browser.tsx"></script></html>');
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(() => {
    const disk = new Map(JSON.parse(sessionStorage.getItem('synthetic-web-browser-disk') ?? '[]'));
    if (!disk.has('codeghost.loginBrowser')) disk.set('codeghost.loginBrowser', 'chrome');
    const fixture = window.__webIpc = { calls: [], disk, unknown: [], installed: [
      { id: 'edge', name: 'Microsoft Edge', path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', source: 'system' },
      { id: 'chrome', name: 'Google Chrome', path: 'D:/工具 空格/chrome.exe', source: 'registry' }],
      hold: false, pending: [], failDetection: false, failSave: false, failLaunch: false, running: true };
    const snapshot = () => ({ id: 'synthetic-preview', pid: 1234, running: fixture.running, exit_code: fixture.running ? null : 0,
      stdout: '', stderr: '', pty: false, rows: null, cols: null });
    const invoke = async (command, args = {}) => {
      if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
      fixture.calls.push({ command, args });
      if (command === 'persistent_kv_migrate_secrets') return null;
      if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
      if (command === 'persistent_kv_set' || command === 'persistent_kv_remove') {
        if (fixture.failSave && args.key === 'codeghost.web-preview-browser.v1') throw Error('合成磁盘写入失败');
        if (command === 'persistent_kv_set') disk.set(args.key, args.value); else disk.delete(args.key);
        sessionStorage.setItem('synthetic-web-browser-disk', JSON.stringify([...disk])); return null;
      }
      if (command === 'detect_web_browsers') {
        if (fixture.hold) await new Promise(resolve => fixture.pending.push(resolve));
        if (fixture.failDetection) throw Error('合成识别失败');
        return structuredClone(fixture.installed);
      }
      if (command === 'open_artifact_web' || command === 'open_local_preview_url') {
        if (fixture.failLaunch) throw Error('合成启动失败'); return null;
      }
      if (command === 'start_process' || command === 'process_status') return snapshot();
      if (command === 'read_file') return { success: true, data: '<h1>合成安全预览</h1><script>throw Error("不应执行")</script>' };
      if (command === 'open_artifact_file' || command === 'open_artifact_with' || command === 'reveal_artifact_file') return 'opened';
      fixture.unknown.push(command); throw Error('禁止未声明调用：' + command);
    };
    window.__TAURI__ = { core: { invoke } }; window.__TAURI_INTERNALS__ = { invoke };
  });
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'warning' && message.text() === 'CodeGhost 存储：原生存储写入失败，当前数据已保留，请重试保存（' + key + '）') report.expectedStorageWarnings.push(message.text());
    else if (message.type() === 'error' || message.type() === 'warning') report.consoleErrors.push(message.text());
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/web-browser-preview');
  await check('首次打开自动识别Edge/Chrome并弹确认，未确认不写盘/不打开；取消恢复焦点', async () => {
    await mainOpen().click(); await dialog().getByRole('radio', { name: /Microsoft Edge/ }).waitFor();
    assert.equal((await launches()).length, 0);
    assert.equal(await page.evaluate(key => window.__webIpc.disk.has(key), key), false);
    assert.match(await dialog().textContent(), /D:\/工具 空格\/chrome.exe/);
    await capture('confirmation-dark');
    await page.keyboard.press('Escape'); await dialog().waitFor({ state: 'hidden' });
    await mainOpen().waitFor({ state: 'visible' });
    assert.equal((await launches()).length, 0);
    assert.equal(await page.evaluate(key => window.__webIpc.disk.has(key), key), false);
  });
  await check('确认Chrome后先保存再传给原生HTML打开，账户登录偏好不变', async () => {
    await mainOpen().click(); await dialog().getByRole('radio', { name: /Google Chrome/ }).check(); await confirm();
    const calls = await launches(); assert.equal(calls.length, 1); assert.equal(calls[0].command, 'open_artifact_web');
    assert.equal(calls[0].args.browser, 'chrome'); assert.equal(calls[0].args.browserPath, 'D:/工具 空格/chrome.exe');
    assert.equal(calls[0].args.path, '成果/鹈鹕 骑车 #1.html');
    const state = await page.evaluate(key => ({ saved: JSON.parse(window.__webIpc.disk.get(key)), login: window.__webIpc.disk.get('codeghost.loginBrowser') }), key);
    assert.equal(state.saved.browser, 'chrome'); assert.equal(state.login, 'chrome');
  });
  await check('下次打开复用配置，双击不重复启动；应用重新加载后仍复用', async () => {
    await mainOpen().dblclick(); await page.getByLabel('网页浏览器状态').waitFor();
    assert.equal((await launches()).length, 2); assert.equal(await dialog().count(), 0);
    await page.reload(); await mainOpen().click(); await page.getByLabel('网页浏览器状态').waitFor();
    assert.equal((await launches()).length, 1); assert.equal((await launches())[0].args.browser, 'chrome');
  });
  await check('从成果入口重新检测并改用Edge，只保存不自动打开', async () => {
    const before = (await launches()).length;
    await configure().click(); await dialog().getByRole('radio', { name: /Microsoft Edge/ }).check(); await confirm(false);
    assert.equal((await launches()).length, before);
    await page.getByRole('group', { name: '成果网页浏览器', exact: true }).getByText(/Microsoft Edge/).waitFor();
    await mainOpen().click(); await page.getByLabel('网页浏览器状态').waitFor(); assert.equal((await launches()).at(-1).args.browser, 'edge');
  });
  await check('已配置浏览器移除或路径改变需重新确认，不静默回退', async () => {
    await page.evaluate(() => { window.__webIpc.installed = window.__webIpc.installed.filter(item => item.id !== 'edge'); });
    const before = (await launches()).length;
    await mainOpen().click(); await dialog().getByRole('alert').waitFor();
    assert.equal((await launches()).length, before); assert.match(await dialog().getByRole('alert').textContent(), /不会自动改用/);
    assert.equal(await dialog().getByRole('radio', { name: /Microsoft Edge/ }).isDisabled(), true);
    await dialog().getByRole('radio', { name: /Google Chrome/ }).check(); await confirm();
    assert.equal((await launches()).at(-1).args.browser, 'chrome');
  });
  await check('均未发现时明确提示，可由用户确认系统默认；取消不覆盖原配置', async () => {
    await page.evaluate(() => { window.__webIpc.installed = []; });
    await configure().click(); await dialog().getByRole('radio', { name: /系统默认浏览器/ }).waitFor();
    assert.equal(await dialog().getByRole('radio', { name: /Google Chrome/ }).isDisabled(), true);
    await capture('no-installed-browser');
    await dialog().getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__browserView.choice().browser), 'chrome');
    await configure().click(); await dialog().getByRole('radio', { name: /系统默认浏览器/ }).check(); await confirm(false);
    await mainOpen().click(); await page.getByLabel('网页浏览器状态').waitFor(); assert.equal((await launches()).at(-1).args.browser, 'default');
  });
  await check('识别失败可见、不自动配置；刷新后可恢复', async () => {
    await page.evaluate(() => { window.__webIpc.failDetection = true; }); await configure().click();
    await dialog().getByRole('alert').waitFor(); assert.match(await dialog().getByRole('alert').textContent(), /识别失败或超时/);
    await page.evaluate(() => { window.__webIpc.failDetection = false; }); await dialog().getByRole('button', { name: '重新识别浏览器' }).click();
    await dialog().getByRole('radio', { name: /系统默认浏览器/ }).waitFor(); await dialog().getByRole('button', { name: '取消', exact: true }).click();
  });
  await check('识别期间取消或切换项目，迟到结果不复活弹窗、不写配置/启动', async () => {
    await page.evaluate(() => { window.__webIpc.hold = true; }); await configure().click();
    await dialog().getByText('正在识别本机浏览器…').waitFor(); await dialog().getByRole('button', { name: '取消', exact: true }).click();
    await page.evaluate(() => { window.__webIpc.hold = false; window.__webIpc.pending.splice(0).forEach(resolve => resolve()); });
    assert.equal(await dialog().count(), 0);
    await page.evaluate(() => { window.__webIpc.hold = true; }); await configure().click(); await dialog().getByText('正在识别本机浏览器…').waitFor();
    await page.evaluate(() => { window.__browserView.setWorkspace('D:/fixture/two'); }); await dialog().waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.__webIpc.hold = false; window.__webIpc.pending.splice(0).forEach(resolve => resolve()); });
    assert.equal(await dialog().count(), 0); assert.equal(await page.evaluate(() => window.__browserView.choice().browser), 'default');
    await page.evaluate(() => window.__browserView.setWorkspace('D:/fixture/one'));
  });
  await check('保存失败不会打开；原生打开失败有可见提示、不静默切换', async () => {
    await configure().click(); await dialog().getByRole('radio', { name: /系统默认浏览器/ }).waitFor();
    await page.evaluate(() => { window.__webIpc.failSave = true; });
    const before = (await launches()).length; await dialog().getByRole('button', { name: '确认配置', exact: true }).click();
    await dialog().getByRole('alert').waitFor(); assert.match(await dialog().getByRole('alert').textContent(), /未打开网页/); assert.equal((await launches()).length, before);
    await page.evaluate(() => { window.__webIpc.failSave = false; }); await confirm(false);
    await page.evaluate(() => { window.__webIpc.failLaunch = true; }); await mainOpen().click();
    await page.getByLabel('网页浏览器状态').filter({ hasText: '未能将网页' }).waitFor();
    await page.evaluate(() => { window.__webIpc.failLaunch = false; });
  });
  await check('本地服务预览按当前进程再次核验，确认期间退出不会打开旧地址', async () => {
    await scenario('Preview'); const before = (await launches()).length;
    await mainOpen().click(); await page.getByLabel('网页浏览器状态').waitFor();
    assert.equal((await launches()).length, before + 1); assert.equal((await launches()).at(-1).command, 'open_local_preview_url');
    await page.evaluate(() => { window.__webIpc.running = false; }); await mainOpen().click();
    await page.getByText(/网页预览已停止/).waitFor();
    assert.equal((await launches()).length, before + 1);
    await page.evaluate(async () => { window.__webIpc.running = true; await window.__browserView.restartPreview(); await window.__browserView.clearChoice(); });
    await mainOpen().click(); await dialog().getByRole('radio', { name: /系统默认浏览器/ }).waitFor();
    await page.evaluate(() => { window.__webIpc.running = false; });
    await dialog().getByRole('button', { name: '确认配置并打开', exact: true }).click();
    await page.getByText(/网页预览已停止/).waitFor();
    assert.equal((await launches()).length, before + 1);
    await dialog().waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__browserView.setDisabled(true));
    assert.equal(await mainOpen().isDisabled(), true);
    await page.evaluate(() => window.__browserView.setDisabled(false));
  });
  await check('设置独立入口支持确认配置；亮色、最小桌面窗口弹窗无横向溢出，Tab焦点留在弹窗', async () => {
    await page.evaluate(() => { window.__webIpc.installed = [
      { id: 'edge', name: 'Microsoft Edge', path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', source: 'system' },
      { id: 'chrome', name: 'Google Chrome', path: 'D:/工具 空格/chrome.exe', source: 'registry' }]; });
    await page.getByRole('group', { name: '成果网页浏览器' }).getByRole('button', { name: '配置浏览器', exact: true }).click();
    await dialog().getByRole('radio', { name: /系统默认浏览器/ }).waitFor();
    await dialog().getByRole('radio', { name: /Google Chrome/ }).check();
    await dialog().getByRole('radio', { name: /系统默认浏览器/ }).check();
    await page.evaluate(() => { document.getElementById('app').dataset.theme = 'light'; }); await capture('confirmation-light');
    await page.setViewportSize({ width: 1024, height: 768 }); await capture('confirmation-desktop-compact');
    assert.ok(await dialog().evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    for (let count = 0; count < 8; count++) { await page.keyboard.press('Tab'); assert.equal(await dialog().evaluate(element => element.contains(document.activeElement)), true); }
    await confirm(false); await page.setViewportSize({ width: 1280, height: 960 });
  });
  await check('Java/PDF入口不走网页浏览器，原有文件应用和内嵌预览保留', async () => {
    await scenario('Java'); assert.equal(await configure().count(), 0); const before = (await launches()).length;
    await mainOpen().click(); assert.equal((await launches()).length, before);
    await scenario('PDF'); await mainOpen().click();
    assert.equal(await page.evaluate(() => window.__webIpc.calls.filter(call => call.command === 'open_artifact_file').length), 1);
    await scenario('HTML');
  });
  await check('组件卸载清理订阅，迟到检测结果不再打开或写配置', async () => {
    const before = (await launches()).length;
    await page.evaluate(() => { window.__webIpc.hold = true; }); await configure().click();
    await dialog().getByText('正在识别本机浏览器…').waitFor();
    await page.evaluate(() => window.__browserView.unmount()); await dialog().waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.__webIpc.hold = false; window.__webIpc.pending.splice(0).forEach(resolve => resolve()); });
    assert.equal((await launches()).length, before);
  });
  assert.deepEqual(await page.evaluate(() => window.__webIpc.unknown), []);
  assert.equal(report.expectedStorageWarnings.length, 1);
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.externalRequests, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); if (page) await capture('failure').catch(() => {}); process.exitCode = 1; }
finally {
  if (page) await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage().catch(() => [])));
  if (context) { await context.close(); report.cleanup.context = 'closed'; }
  if (browser) { await browser.close(); report.cleanup.browser = 'closed'; }
  if (server) { await server.close(); report.cleanup.server = 'closed'; }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, checks: report.checks, evidence: output, error: report.error }, null, 2));
}
