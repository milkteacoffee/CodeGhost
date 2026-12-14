import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = await realpath(resolve(process.argv[2] ?? ''));
const evidenceRoot = resolve(process.argv[3] ?? '');
for (const directory of [dist, evidenceRoot]) {
  assert.ok(directory.split(/[\\/]/).includes('.dgb-local'), '浏览器验证仅允许独立.dgb-local输入和证据目录');
}
const modulePath = process.env.CODEGHOST_BROWSER_MODULE;
const executablePath = process.env.CODEGHOST_BROWSER_EXE;
assert.ok(modulePath && executablePath, '显式指定已有浏览器测试模块和浏览器，不安装依赖或读取个人配置');
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
await mkdir(evidenceRoot, { recursive: true });
const output = await mkdtemp(join(evidenceRoot, 'case-'));
const size = JSON.parse(await readFile(join(dist, 'frontend-size-budget.json'), 'utf8'));
for (const chunk of size.chunks) assert.equal((await readFile(join(dist, chunk.fileName))).byteLength, chunk.bytes);
const modalFile = size.chunks.find(chunk => /(?:^|\/)Modals-[^/]+\.js$/.test(chunk.fileName))?.fileName;
assert.ok(modalFile, '真实设置模块必须有独立按需chunk');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'GET');
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const filename = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
    const local = relative(dist, filename);
    assert.ok(local && !local.startsWith('..'));
    assert.ok((await stat(filename)).isFile());
    response.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(await readFile(filename));
  } catch { response.writeHead(404); response.end('not found'); }
});
await new Promise(ready => server.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { startedAt: new Date().toISOString(), dist, output, app: size.app, checks: [], externalRequests: [],
  limitations: ['真实生产前端与独立Chromium，合成内存IPC；不是真实Tauri、Provider、EXE或人工签收'], releaseAccepted: false };
let browser;
async function check(name, run) {
  const result = { name, status: 'running' };
  report.checks.push(result);
  try { result.observed = await run(); result.status = 'passed'; }
  catch (error) { result.status = 'failed'; result.error = error.stack || String(error); throw error; }
}
async function pageFor(mode = 'normal') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: false });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin + '/')) return route.continue();
    report.externalRequests.push(url);
    return route.abort();
  });
  await context.addInitScript(() => {
    const calls = [];
    const disk = new Map();
    const callbacks = new Map();
    let callbackId = 0;
    const prefs = { ctxMax: 200000, themeMode: 'dark', reviewCollapsed: true, recentWorkspacePaths: [] };
    disk.set('codeghost.prefs.v1', JSON.stringify(prefs));
    disk.set('codeghost.update.auto-check.v1', 'false');
    disk.set('codeghost.sessions', JSON.stringify({ work: [{ id: 'budget-browser-session', title: '合成会话', model: 'fixture', time: '2026-10-30', status: 'done', badge: ['done', '已完成'], meta: '', chips: [], messages: [], files: [], workspacePath: '' }] }));
    for (const [key, value] of disk) localStorage.setItem(key, value);
    window.__settingsBudgetFixture = { calls, disk, callbacks };
    const invoke = async (command, args = {}) => {
      calls.push(command);
      const key = String(args.key ?? '');
      if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') return disk.get(key) ?? null;
      if (command === 'persistent_kv_set') { disk.set(key, String(args.value)); return; }
      if (command === 'persistent_kv_remove') { disk.delete(key); return; }
      if (command === 'persistent_kv_migrate_secrets') return 0;
      if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
        const currentValue = disk.get(key) ?? null;
        if ((args.guards ?? []).some(guard => (disk.get(guard.key) ?? null) !== guard.expected) || args.expected !== currentValue) return { swapped: false, currentValue };
        if (args.value === null) disk.delete(key); else disk.set(key, args.value);
        return { swapped: true, currentValue: args.value };
      }
      if (command === 'get_api_key') return null;
      if (command.includes('system_resources') || command === 'set_agent_memory_limit') return { cpuPercent: 0, gpuPercent: null, systemMemoryUsedBytes: 1024, systemMemoryTotalBytes: 17179869184, processMemoryBytes: 1024, agentMemoryLimitBytes: 4294967296, memoryLimitSupported: false, sampledAtMs: 0 };
      if (command === 'command_sandbox_status') return { available: false, enabled: false, reason: '合成浏览器', failure_policy: 'refuse' };
      if (command.startsWith('plugin:event|') || command.startsWith('plugin:window|') || command.startsWith('plugin:webview|')) return 1;
      if (['list_project_skills','list_mcp_servers','mcp_list_servers','mcp_list_tools','list_mcp_tools','list_processes'].includes(command)) return [];
      throw new Error('隔离浏览器禁止未声明原生调用：' + command);
    };
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_INTERNALS__ = { invoke, transformCallback: callback => { const id = ++callbackId; callbacks.set(id, callback); return id; }, unregisterCallback: id => callbacks.delete(id), metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } } };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__CODEGHOST_TEST__ = true;
  });
  const page = await context.newPage();
  const errors = [];
  const modules = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith(modalFile)) modules.push(request.url()); });
  let release;
  const pending = new Promise(ready => { release = ready; });
  if (mode === 'delay') await page.route('**/' + modalFile, async route => { await pending; await route.continue(); });
  if (mode === 'fail') await page.route('**/' + modalFile, route => route.abort());
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.locator('#chatInput').waitFor();
  await page.locator('#chatInput').fill('保留当前未提交输入');
  return { context, page, errors, modules, release };
}
try {
  const profile = await mkdtemp(join(output, 'profile-'));
  browser = (await chromium.launchPersistentContext(profile, { executablePath, headless: true, args: ['--disable-background-networking', '--no-first-run', '--no-default-browser-check'] })).browser();
  await check('首屏不加载设置、加载期间Esc返回并保留输入、完成加载不抢焦点', async () => {
    const current = await pageFor('delay');
    const { page } = current;
    try {
      assert.equal(current.modules.length, 0);
      const entry = page.getByRole('button', { name: '打开设置', exact: true });
      await entry.click();
      await page.getByRole('status').filter({ hasText: '正在加载设置' }).waitFor();
      await page.getByRole('button', { name: '返回对话', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开设置');
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      current.release();
      await entry.click();
      await page.locator('#settings-tab-general').waitFor();
      await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement));
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.getByRole('dialog').evaluate(element => element.contains(document.activeElement)), true);
      await page.screenshot({ path: join(output, 'settings-loaded.png') });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开设置');
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      assert.deepEqual(current.errors, []);
      return { settingsRequests: current.modules.length, draftPreserved: true, keyboardAndFocus: true };
    } finally { current.release(); await current.context.close(); }
  });
  await check('真实设置11分类、费用保存和关于历史完整可达', async () => {
    const current = await pageFor();
    const { page } = current;
    try {
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      await page.locator('#settings-tab-general').waitFor();
      await page.getByRole('switch', { name: '高级功能', exact: true }).click();
      const tabs = await page.getByRole('tab').evaluateAll(elements => elements.map(element => element.id));
      assert.equal(tabs.length, 11);
      for (const id of tabs) { await page.locator('#' + id).click(); await page.locator('#settings-panel').waitFor(); }
      await page.locator('#settings-tab-usage').click();
      await page.getByLabel('每个任务花费上限（元）', { exact: true }).fill('2.5');
      await page.getByRole('button', { name: '保存花费上限', exact: true }).click();
      await page.waitForFunction(() => JSON.parse(window.__settingsBudgetFixture.disk.get('codeghost.usage-budget.v1') ?? '{}').task === 2.5);
      await page.locator('#settings-tab-about').click();
      assert.ok(await page.locator('.version-history-item').count() > 0 || (await page.getByRole('dialog').innerText()).includes('个版本'));
      await page.screenshot({ path: join(output, 'settings-history.png') });
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      assert.deepEqual(current.errors, []);
      return { classifications: tabs.length, savedTask: 2.5, draftPreserved: true };
    } finally { await current.context.close(); }
  });
  await check('加载失败可见、返回按钮和Esc关闭均不清除对话', async () => {
    const current = await pageFor('fail');
    const { page } = current;
    try {
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '设置界面加载失败' }).waitFor();
      await page.screenshot({ path: join(output, 'settings-failure.png') });
      await page.getByRole('button', { name: '返回对话', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '设置界面加载失败' }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开设置');
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      assert.deepEqual(current.errors, []);
      return { visibleFailure: true, returnAndEscape: true, draftPreserved: true };
    } finally { await current.context.close(); }
  });
  await check('对话上限按需加载、保存和重新打开保留设置', async () => {
    const current = await pageFor();
    const { page } = current;
    try {
      assert.equal(current.modules.length, 0);
      const entry = page.locator('button.ctx-summary');
      await entry.click();
      await page.getByRole('textbox', { name: '对话上限数值', exact: true }).fill('120000');
      await page.getByRole('button', { name: '保存对话上限', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => JSON.parse(window.__settingsBudgetFixture.disk.get('codeghost.prefs.v1') ?? '{}').ctxMax === 120000);
      await page.locator('#toast').filter({ hasText: '对话上限已设为' }).waitFor();
      await entry.click();
      assert.equal(await page.getByRole('textbox', { name: '对话上限数值', exact: true }).inputValue(), '120000');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '调整对话上限');
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      assert.deepEqual(current.errors, []);
      return { settingsRequests: current.modules.length, savedContext: 120000, toastVisible: true, draftPreserved: true };
    } finally { await current.context.close(); }
  });
  await check('对话上限加载失败可见并在窄屏返回原输入', async () => {
    const current = await pageFor('fail');
    const { page } = current;
    try {
      await page.getByRole('button', { name: '调整对话上限', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '对话上限界面加载失败' }).waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'alert');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: '返回对话', exact: true }).waitFor();
      const box = await page.getByRole('dialog').boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844);
      await page.screenshot({ path: join(output, 'context-failure-narrow.png') });
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#chatInput').inputValue(), '保留当前未提交输入');
      assert.deepEqual(current.errors, []);
      return { contextFailureVisible: true, messageInitiallyFocused: true, narrowDialogInViewport: true, draftPreserved: true };
    } finally { await current.context.close(); }
  });
  assert.deepEqual(report.externalRequests, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error.stack || String(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await new Promise(done => server.close(done));
  report.finishedAt = new Date().toISOString();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
