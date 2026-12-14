import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { interactionHelpCoverage } from './interaction-help.coverage.mjs';

const evidenceRoot = resolve(process.argv[2] || '../.dgb-local/interaction-help');
assert.ok(evidenceRoot.split(/[\\/]/).includes('.dgb-local'), '证据仅允许写入独立.dgb-local目录');
const modulePath = process.env.CODEGHOST_BROWSER_MODULE;
const executablePath = process.env.CODEGHOST_BROWSER_EXE;
assert.ok(modulePath && executablePath, '显式指定已有Playwright模块与浏览器，不安装依赖或读取个人配置');
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
await mkdir(evidenceRoot, { recursive: true });
const output = await mkdtemp(join(evidenceRoot, 'case-'));
const dist = join(output, 'fixture-dist');
const coverage = interactionHelpCoverage();
await build({ configFile: false, envDir: false, publicDir: false, plugins: [coverage.plugin, react()],
  build: { outDir: dist, minify: false, sourcemap: true, rollupOptions: { input: resolve('src/__tests__/interaction-help.browser.tsx'), output: { entryFileNames: 'fixture.js' } } } });
const css = (await readdir(join(dist, 'assets'))).filter(name => name.endsWith('.css'));
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + css.map(name => '<link rel="stylesheet" href="/assets/' + name + '">').join('') + '</head><body><script type="module" src="/fixture.js"></script></body></html>';
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'GET');
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    if (pathname === '/') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return; }
    const filename = resolve(dist, '.' + pathname);
    const local = relative(dist, filename);
    assert.ok(local && !local.startsWith('..') && !local.includes(':'));
    response.writeHead(200, { 'Content-Type': extname(filename) === '.css' ? 'text/css' : 'application/javascript' });
    response.end(await readFile(filename));
  } catch { response.writeHead(404); response.end('not found'); }
});
await new Promise(ready => server.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + server.address().port;
const results = [];
const external = [];
const cleanup = { contextsCreated: 0, contextsClosed: 0, browserCreated: false, browserClosed: false, serverClosed: false, errors: [] };
let browser;
let browserVersion;
let startupError;
function seed() {
  const now = Date.now();
  const state = { version: 1, tasks: [], history: [], requests: Array.from({ length: 21 }, (_, index) => ({
    id: 'request-' + index, taskId: 'fixture-task', day: '2026-10-29', providerId: 'fixture-private-provider', model: 'fixture-private-model',
    createdAt: now - index, updatedAt: now - index, reserved: 1, cost: 0, status: 'uncertain', pricing: { inputPerMillion: 1, outputPerMillion: 1 }, maxOutputTokens: 100,
    audits: index === 0 ? [{ at: now - 10, cost: 0, reference: 'fixture-private-reference' }] : [],
  })) };
  const ledger = { entries: ['2026-10-29', '2026-10-28'].map(day => ({ day, purpose: 'development', providerId: 'fixture-private-provider',
    model: 'fixture-private-model', requests: 1, failures: 1, cancelledRequests: 0, inputTokens: 0, outputTokens: 0, cost: 0,
    unpricedRequests: 0, estimatedRequests: 0, sessionIds: [] })), expiredRequests: 0, omittedRequests: 0 };
  return [['codeghost.usage-reservations.v1', JSON.stringify(state)], ['codeghost.usage-ledger.v1', JSON.stringify(ledger)]];
}
async function scenario(name, body, viewport = { width: 1280, height: 900 }, theme = 'dark') {
  const context = await browser.newContext({ viewport, locale: 'zh-CN' });
  cleanup.contextsCreated++;
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(entries => {
    globalThis.__helpCoverage = { counts: {}, hit(id) { this.counts[id] = (this.counts[id] || 0) + 1; },
      value(id, value) { this.hit(id); return value; },
      branch(id, value) { this.hit(id + (value ? ':true' : ':false')); return value; } };
    const state = { disk: new Map(entries), calls: [], exported: [], pendingIndex: [], pendingWrites: [], holdIndex: false,
      holdWrite: false, readFailure: false, exportFailure: false, saveMode: 'ok', unknown: [] };
    window.__helpIpc = state;
    const invoke = async (command, args = {}) => {
      state.calls.push({ command, args });
      if (command === 'persistent_kv_migrate_secrets') return null;
      if (command === 'persistent_kv_list') return [...state.disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') { if (state.readFailure) throw new Error('fixture read failure'); return state.disk.get(args.key) ?? null; }
      if (command === 'persistent_kv_compare_exchange_guarded') {
        if (state.holdWrite) await new Promise(ready => state.pendingWrites.push(ready));
        const currentValue = state.disk.get(args.key) ?? null;
        if (args.expected !== currentValue || args.guards.some(guard => guard.expected !== (state.disk.get(guard.key) ?? null))) return { swapped: false, currentValue };
        if (args.value === null) state.disk.delete(args.key); else state.disk.set(args.key, args.value);
        return { swapped: true, currentValue: args.value };
      }
      if (command === 'refresh_workspace_index') {
        if (state.holdIndex) await new Promise(ready => state.pendingIndex.push(ready));
        return { workspace_path: args.workspacePath, files: 1, symbols: 1, changed_files: 0, last_updated_ms: 1,
          skipped_files: 0, warnings: [], languages: [{ language: 'TypeScript', support: 'exact', files: 1, symbols: 1, heuristic_files: 0, limited_files: 0, warning_files: 0 }] };
      }
      if (command === 'discover_project_check_report') return { checks: [{ label: '识别 ' + args.workspacePath, cmd: 'fixture-check', args: [], source: 'fixture' }], unavailable: [] };
      if (command === 'plugin:dialog|save') return state.saveMode === 'cancel' ? null : 'D:/isolated-test/report.json';
      if (command === 'export_usage_report') { if (state.exportFailure) throw new Error('fixture export failure'); state.exported.push(args); return null; }
      state.unknown.push(command); throw new Error('禁止未声明原生调用：' + command);
    };
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_INTERNALS__ = { invoke };
  }, seed());
  try {
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.locator('#app').evaluate((element, theme) => { element.dataset.theme = theme; }, theme);
    assert.equal(await page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--canvas').trim()),
      { dark: '#09090b', light: '#fafafa', minimal: '#09090b' }[theme], '使用产品实际主题选择器与颜色变量');
    assert.ok(await page.locator('#app').evaluate(element =>
      element.getBoundingClientRect().height >= element.querySelector('main').getBoundingClientRect().height), '夹具主题背景覆盖完整实际内容');
    await page.getByRole('region', { name: '语言支持与项目识别' }).waitFor();
    await page.getByText('共享预约与对账', { exact: true }).click();
    await page.getByRole('heading', { name: '预约记录' }).waitFor();
    await body(page);
    assert.deepEqual(errors, [], '没有未处理页面异常');
    assert.deepEqual(await page.evaluate(() => window.__helpIpc.unknown), [], '没有越界原生调用');
    results.push({ name, status: 'passed', viewport, theme, calls: await page.evaluate(() => window.__helpIpc.calls) });
    console.log('✓ ' + name);
  } catch (error) {
    await page.screenshot({ path: join(output, 'failed-' + results.length + '.png'), fullPage: true });
    results.push({ name, status: 'failed', error: error.stack, errors, calls: await page.evaluate(() => window.__helpIpc?.calls) });
    console.error('✗ ' + name + ': ' + error.message);
  } finally {
    try { coverage.collect(await page.evaluate(() => globalThis.__helpCoverage?.counts || {})); }
    finally { await context.close(); cleanup.contextsClosed++; }
  }
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const disk = page => page.evaluate(() => JSON.stringify([...window.__helpIpc.disk]));
const writes = page => page.evaluate(() => window.__helpIpc.calls.filter(call => call.command === 'persistent_kv_compare_exchange_guarded').length);
async function help(page, control, expected, hover = false) {
  await page.mouse.move(2, 2);
  await page.getByLabel('外部焦点', { exact: true }).focus();
  await page.keyboard.press('Escape');
  const trigger = await control.isDisabled() ? control.locator('..') : control;
  if (await control.isDisabled()) assert.equal(await trigger.getAttribute('class'), 'tooltip-disabled-trigger');
  if (hover) await trigger.hover(); else await trigger.focus();
  const bubble = page.getByRole('tooltip').filter({ hasText: expected });
  await bubble.waitFor();
  assert.match(await bubble.innerText(), expected);
  const identity = await bubble.getAttribute('id');
  assert.ok((await trigger.getAttribute('aria-describedby')).split(' ').includes(identity));
  const box = await bubble.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1);
  await page.keyboard.press('Escape');
  await bubble.waitFor({ state: 'hidden' });
  return trigger;
}
async function form(page, history = false) {
  if (history) {
    await page.getByText('历史未知费用（2 天）', { exact: true }).click();
    await button(page, '2026-10-29 历史未知费用补记').click();
  } else await button(page, '核对此请求').first().click();
  await page.locator('fieldset').waitFor();
}
async function fill(page, amount) {
  await page.getByLabel('账单核对总金额（元）', { exact: true }).fill(amount);
  await page.getByLabel('脱敏凭证编号', { exact: true }).fill('fixture-audit-only');
  await page.getByRole('checkbox').check();
}
try {
  const profile = await mkdtemp(join(output, 'profile-'));
  const persistent = await chromium.launchPersistentContext(profile, { executablePath, headless: true, timeout: 30000, chromiumSandbox: true,
    args: ['--disable-background-networking', '--no-first-run', '--no-default-browser-check'] });
  browser = persistent.browser();
  cleanup.browserCreated = true;
  browserVersion = browser.version();
  await scenario('无项目禁用说明可聚焦且不触发识别', async page => {
    const refresh = button(page, '刷新语言与验证命令');
    const proxy = await help(page, refresh, /请先选择项目文件夹/);
    await proxy.press('Enter');
    await proxy.press('Space');
    await proxy.click();
    assert.equal(await page.evaluate(() => window.__helpIpc.calls.some(call => call.command === 'refresh_workspace_index')), false);
    await page.screenshot({ path: join(output, 'language-no-workspace.png'), fullPage: true });
  });
  await scenario('刷新只识别一次、忙态不可重入、切换项目丢弃旧结果', async page => {
    await page.evaluate(() => { window.__helpIpc.holdIndex = true; window.__helpView.setWorkspace('D:/fixture/one'); });
    const refresh = button(page, '刷新语言与验证命令');
    await help(page, refresh, /不执行测试或安装工具链/, true);
    await refresh.press('Enter');
    await page.waitForFunction(() => window.__helpIpc.pendingIndex.length === 1);
    const proxy = await help(page, refresh, /正在识别/);
    await proxy.press('Enter');
    assert.equal(await page.evaluate(() => window.__helpIpc.calls.filter(call => call.command === 'refresh_workspace_index').length), 1);
    await page.evaluate(() => window.__helpView.setWorkspace('D:/fixture/two'));
    await page.evaluate(() => { window.__helpIpc.holdIndex = false; window.__helpIpc.pendingIndex.splice(0).forEach(ready => ready()); });
    await page.waitForTimeout(80);
    assert.equal(await page.getByText('识别 D:/fixture/one', { exact: true }).count(), 0);
    await refresh.click();
    await page.getByText('项目语言与验证命令', { exact: true }).click();
    await page.getByRole('region', { name: /^项目语言与验证命令/ }).getByText('项目语言：TypeScript', { exact: true }).waitFor();
    await page.getByText('识别 D:/fixture/two', { exact: true }).waitFor();
    await refresh.focus(); await page.getByRole('tooltip').waitFor();
    await page.getByLabel('外部焦点', { exact: true }).click();
    await page.getByRole('tooltip').waitFor({ state: 'hidden' });
  });
  await scenario('预约分页键鼠帮助完整且不改变预算、按钮点击关闭提示', async page => {
    const before = await disk(page);
    await help(page, button(page, '刷新共享状态'), /读取失败不释放原占用/);
    await help(page, button(page, '导出预约对账'), /不包含提示词、密钥或凭证备注/, true);
    await help(page, button(page, '核对此请求').first(), /先停止对应请求/);
    await help(page, button(page, '上一页'), /未显示的记录仍计入预算/);
    await help(page, button(page, '下一页'), /每页最多显示 20 条/);
    await page.getByLabel('外部焦点', { exact: true }).focus();
    await button(page, '下一页').focus(); await page.getByRole('tooltip').waitFor();
    await button(page, '下一页').press('Enter');
    await page.getByRole('tooltip').waitFor({ state: 'hidden' });
    await button(page, '额度与对账说明').click();
    await page.getByText('共 21 条，当前展示 21–21 条', { exact: false }).waitFor();
    assert.equal(await page.locator('tbody tr').count(), 1);
    await help(page, button(page, '下一页'), /下一页/);
    await button(page, '上一页').click();
    assert.equal(await page.locator('tbody tr').count(), 20);
    assert.equal(await disk(page), before); assert.equal(await writes(page), 0);
  });
  await scenario('对账禁用帮助、日期无障碍名与取消不释放占用', async page => {
    const before = await disk(page);
    await form(page);
    const save = button(page, '保存核对结果');
    const proxy = await help(page, save, /确认请求已停止/);
    await proxy.press('Enter'); assert.equal(await writes(page), 0);
    await page.getByLabel('账单核对总金额（元）', { exact: true }).fill('0.0123');
    await help(page, button(page, '取消核对'), /不修改账本或释放预算占用/);
    assert.equal(await page.getByLabel('账单核对总金额（元）', { exact: true }).inputValue(), '0.0123');
    await button(page, '取消核对').press('Enter');
    assert.equal(await page.locator('fieldset').count(), 0);
    await form(page, true);
    await page.getByText('2026-10-29 历史未知费用补记', { exact: true }).last().waitFor();
    await help(page, button(page, '2026-10-28 历史未知费用补记'), /标记可重叠/);
    await button(page, '取消核对').click();
    assert.equal(await disk(page), before); assert.equal(await writes(page), 0);
  });
  await scenario('真实预算接口保存零金额、忙态代理不重复保存或取消', async page => {
    await form(page); await fill(page, '0');
    await page.getByText('历史未知费用（2 天）', { exact: true }).click();
    await page.evaluate(() => { window.__helpIpc.holdWrite = true; });
    await button(page, '保存核对结果').press('Enter');
    await page.waitForFunction(() => window.__helpIpc.pendingWrites.length === 1);
    const proxy = await help(page, button(page, '保存核对结果'), /不会重复保存/);
    await proxy.press('Enter');
    await proxy.press('Space');
    await proxy.click();
    await help(page, button(page, '取消核对'), /完成后才能关闭表单/);
    await help(page, button(page, '导出预约对账'), /正在保存或导出/);
    await help(page, button(page, '刷新共享状态'), /正在保存或导出/);
    await help(page, button(page, '核对此请求').first(), /当前核对对象不会改变/);
    await help(page, button(page, '2026-10-28 历史未知费用补记'), /当前核对日期不会改变/);
    assert.equal(await writes(page), 1); assert.equal(await page.locator('fieldset').count(), 1);
    await page.screenshot({ path: join(output, 'reconcile-busy.png'), fullPage: true });
    await page.evaluate(() => { window.__helpIpc.holdWrite = false; window.__helpIpc.pendingWrites.splice(0).forEach(ready => ready()); });
    await page.getByRole('status').filter({ hasText: '核对已保存' }).waitFor();
    const state = await page.evaluate(() => JSON.parse(window.__helpIpc.disk.get('codeghost.usage-reservations.v1')));
    assert.equal(state.requests[0].status, 'reconciled'); assert.equal(state.requests[0].cost, 0);
    assert.equal(state.requests[0].audits.length, 2); assert.equal(state.requests.length, 21);
    assert.equal(await writes(page), 1); assert.equal(await page.locator('fieldset').count(), 0);
  });
  await scenario('账单修订与退款重新确认后保留原审计', async page => {
    await form(page);
    await fill(page, '2');
    await button(page, '保存核对结果').click();
    await page.getByRole('status').filter({ hasText: '核对已保存' }).waitFor();
    const request = await page.evaluate(() => JSON.parse(window.__helpIpc.disk.get('codeghost.usage-reservations.v1')).requests[0]);
    await button(page, '下一页').click();
    await page.locator('tr').filter({ has: page.locator('span[title="' + request.id + '"]') }).getByRole('button', { name: '核对此请求' }).click();
    await page.getByLabel('凭证类型').selectOption('refund');
    await page.getByLabel('脱敏凭证编号').fill('fixture-refund');
    await page.getByRole('checkbox').check();
    await page.getByLabel('退款后净额（元）').fill('0.75');
    assert.equal(await button(page, '保存核对结果').isDisabled(), true);
    await page.getByRole('checkbox').check();
    await button(page, '保存核对结果').click();
    await page.getByRole('status').filter({ hasText: '核对已保存' }).waitFor();
    const revised = await page.evaluate(() => JSON.parse(window.__helpIpc.disk.get('codeghost.usage-reservations.v1')).requests[0]);
    assert.equal(revised.cost, 0.75);
    assert.deepEqual(revised.audits.slice(0, -1), request.audits);
    assert.equal(revised.audits.at(-1).kind, 'refund');
  });
  await scenario('错误金额保留表单及原记录、历史补记走原预算接口', async page => {
    await form(page);
    await page.getByRole('checkbox').check();
    assert.equal(await button(page, '保存核对结果').isDisabled(), true);
    await page.getByLabel('账单核对总金额（元）', { exact: true }).fill('-1');
    assert.equal(await button(page, '保存核对结果').isDisabled(), true);
    await fill(page, '-1');
    const before = await disk(page);
    await button(page, '保存核对结果').click();
    await page.getByRole('status').filter({ hasText: '请输入非负核对金额' }).waitFor();
    assert.equal(await disk(page), before); assert.equal(await writes(page), 0);
    await button(page, '取消核对').click(); await form(page, true);
    await page.getByLabel('本次补记金额（元）', { exact: true }).fill('0.25');
    await page.getByLabel('脱敏凭证编号', { exact: true }).fill('fixture-history-only'); await page.getByRole('checkbox').check();
    await button(page, '保存核对结果').click();
    await page.getByRole('status').filter({ hasText: '核对已保存' }).waitFor();
    const state = await page.evaluate(() => JSON.parse(window.__helpIpc.disk.get('codeghost.usage-reservations.v1')));
    assert.equal(state.history.length, 1); assert.equal(state.history[0].day, '2026-10-29'); assert.equal(state.history[0].addedCost, 0.25);
    assert.equal(await writes(page), 1);
  });
  await scenario('刷新失败、导出取消与失败均保留预算，成功导出含全部匿名记录', async page => {
    const before = await disk(page);
    const reads = await page.evaluate(() => window.__helpIpc.calls.filter(call => call.command === 'persistent_kv_get').length);
    await button(page, '刷新共享状态').click();
    await page.waitForFunction(reads => window.__helpIpc.calls.filter(call => call.command === 'persistent_kv_get').length >= reads + 4, reads);
    await page.evaluate(() => { window.__helpIpc.readFailure = true; }); await button(page, '刷新共享状态').click();
    await page.getByRole('status').filter({ hasText: '刷新失败，原占用保留' }).waitFor();
    await page.evaluate(() => { window.__helpIpc.readFailure = false; window.__helpIpc.saveMode = 'cancel'; });
    await button(page, '导出预约对账').click();
    await page.waitForFunction(() => window.__helpIpc.calls.some(call => call.command === 'plugin:dialog|save'));
    await page.waitForFunction(() => !document.querySelector('.usage-toolbar button[disabled]'));
    assert.equal(await page.evaluate(() => window.__helpIpc.exported.length), 0);
    await page.evaluate(() => { window.__helpIpc.saveMode = 'ok'; window.__helpIpc.exportFailure = true; });
    await button(page, '导出预约对账').click();
    await page.getByRole('status').filter({ hasText: '对账记录导出失败' }).waitFor();
    await page.evaluate(() => { window.__helpIpc.exportFailure = false; }); await button(page, '导出预约对账').click();
    await page.getByRole('status').filter({ hasText: '已导出全部预约' }).waitFor();
    const exported = await page.evaluate(() => window.__helpIpc.exported);
    assert.equal(exported.length, 1); assert.equal(JSON.parse(exported[0].content).requests.length, 21);
    assert.doesNotMatch(exported[0].content, /fixture-private|fixture-task|request-0/);
    assert.equal(await disk(page), before); assert.equal(await writes(page), 0);
  });
  await scenario('窄屏放大后帮助不越界、Escape关闭且卸载清理浮层', async page => {
    await page.evaluate(() => { document.documentElement.style.zoom = '1.5'; });
    await help(page, button(page, '导出预约对账'), /匿名预约/);
    const trigger = button(page, '刷新语言与验证命令').locator('..');
    await trigger.focus(); await page.getByRole('tooltip').waitFor();
    await page.getByRole('tooltip').evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await page.screenshot({ path: join(output, 'narrow-zoom-tooltip.png'), fullPage: true });
    await page.evaluate(() => window.__helpView.unmount());
    await page.getByRole('tooltip').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[aria-describedby]').count(), 0);
  }, { width: 480, height: 800 });
  for (const theme of ['dark', 'light', 'minimal']) {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 800, height: 600 }, { width: 390, height: 700 },
      { width: 900, height: 380 }, { width: 320, height: 600 }]) {
      await scenario(`九类帮助完整性 ${theme} ${viewport.width}×${viewport.height}`, async page => {
        const before = await disk(page);
        await help(page, button(page, '刷新语言与验证命令'), /请先选择项目文件夹/);
        await help(page, button(page, '刷新共享状态'), /读取失败不释放原占用/);
        await help(page, button(page, '导出预约对账'), /不包含提示词、密钥或凭证备注/, true);
        await help(page, button(page, '核对此请求').first(), /先停止对应请求/);
        await help(page, button(page, '上一页'), /未显示的记录仍计入预算/);
        await help(page, button(page, '下一页'), /每页最多显示 20 条/);
        await form(page);
        await help(page, button(page, '保存核对结果'), /确认请求已停止/);
        await help(page, button(page, '取消核对'), /不修改账本或释放预算占用/);
        await button(page, '取消核对').click();
        await page.getByText('历史未知费用（2 天）', { exact: true }).click();
        await help(page, button(page, '2026-10-28 历史未知费用补记'), /标记可重叠/);
        assert.equal(await disk(page), before);
        assert.equal(await writes(page), 0);
        if (viewport.width === 390) {
          await page.getByLabel('外部焦点', { exact: true }).focus();
          await button(page, '2026-10-28 历史未知费用补记').focus();
          const bubble = page.getByRole('tooltip');
          await bubble.waitFor();
          await bubble.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
          await page.screenshot({ path: join(output, `help-${theme}-390.png`), fullPage: true });
        }
      }, viewport, theme);
    }
  }
} catch (error) {
  startupError = error.stack;
  throw error;
} finally {
  if (browser) {
    try { await browser.close(); cleanup.browserClosed = true; }
    catch (error) { cleanup.errors.push(String(error)); }
  }
  try {
    server.closeAllConnections();
    await new Promise((ready, reject) => server.close(error => error ? reject(error) : ready()));
    cleanup.serverClosed = true;
  } catch (error) { cleanup.errors.push(String(error)); }
  const input = await readFile('src/__tests__/interaction-help.browser.tsx');
  await writeFile(join(output, 'coverage.json'), JSON.stringify(coverage.report(), null, 2) + '\n');
  await writeFile(join(output, 'report.json'), JSON.stringify({ results, external, browserVersion, startupError, cleanup,
    fixtureSha256: createHash('sha256').update(input).digest('hex'),
    boundary: '实际React组件及预算API；内存合成IPC，未运行Tauri/真实Provider或写入真实导出文件', releaseAccepted: false }, null, 2) + '\n');
  console.log('证据：' + output);
}
assert.equal(external.length, 0, '禁止页面外联');
assert.equal(results.length, 24);
assert.equal(results.filter(result => result.status === 'failed').length, 0, '全部交互帮助回归必须通过');
assert.equal(cleanup.contextsClosed, cleanup.contextsCreated);
assert.equal(cleanup.browserClosed, true);
assert.equal(cleanup.serverClosed, true);
assert.deepEqual(cleanup.errors, []);
const report = coverage.report();
assert.equal(Object.keys(report.modules).length, 2, '两个实际组件都必须进入覆盖率范围');
for (const [file, module] of Object.entries(report.modules)) {
  for (const [kind, metric] of Object.entries(module.metrics)) assert.ok(metric.total > 0 && metric.percent >= 90,
    file + ' ' + kind + '覆盖率须至少90%：' + JSON.stringify(metric));
}
