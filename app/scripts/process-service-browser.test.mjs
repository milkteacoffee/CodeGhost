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
const output = path.resolve(process.env.CODEGHOST_SERVICE_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/process-service-20261110/browser-final-pass'));
await mkdir(output, { recursive: true });
const report = { scope: '真实后台/服务/活动组件，隔离桌面Chrome及合成IPC；原生Node HTTP另行验证，不冒充准确EXE或Provider', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); console.log('PASS ' + name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    cacheDir: path.join(output, 'vite-cache'), plugins: [react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/service-test', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/service-test',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/process-service.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    const mock = { processes: new Map(), next: 0, checks: 0, stops: 0, opens: [], failLog: false, holdLog: false,
      status: 200, failCheck: false, stringError: false, failOpen: false, holdCheck: false, holdOpen: false,
      cancels: 0, pending: new Map(), release: null, releaseLog: null, releaseOpen: null, log: 'Local: http://127.0.0.1:4321/\n' };
    window.__serviceMock = mock;
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
      if (command === 'start_process') {
        const value = { id: 'process-' + ++mock.next, pid: 1000 + mock.next, running: true, exit_code: null,
          stdout: mock.log, stderr: '', pty: false, rows: null, cols: null };
        mock.processes.set(value.id, value); return { ...value };
      }
      if (command === 'process_status_summaries') return args.processIds.map(id => ({ ...mock.processes.get(id) }));
      if (command === 'process_status') {
        if (mock.holdLog) await new Promise(resolve => { mock.releaseLog = resolve; });
        if (mock.failLog) throw new Error('日志读取失败');
        return { ...mock.processes.get(args.processId) };
      }
      if (command === 'check_process_service') {
        mock.checks++;
        if (mock.holdCheck) await new Promise((resolve, reject) => { mock.release = resolve; mock.pending.set(args.requestId, reject); });
        mock.pending.delete(args.requestId);
        if (mock.failCheck) throw mock.stringError ? '本机检测错误' : new Error('本机服务检测超时');
        return { process_id: args.processId, pid: args.pid, url: args.url, ready: mock.status === 200, http_status: mock.status,
          elapsed_ms: 21, body_preview: '<script>不可执行</script> {"ok":true}', body_truncated: mock.status === 200,
          error: mock.status === 200 ? '' : 'HTTP ' + mock.status + '，服务尚未就绪' };
      }
      if (command === 'cancel_command') { mock.cancels++; mock.pending.get(args.commandId)?.(new Error('Request cancelled')); return; }
      if (command === 'open_local_preview_url') {
        if (mock.holdOpen) await new Promise(resolve => { mock.releaseOpen = resolve; });
        if (mock.failOpen) throw mock.stringError ? '打开错误' : new Error('未找到浏览器');
        mock.opens.push(args); return;
      }
      if (command === 'stop_process') { mock.stops++; const value = mock.processes.get(args.processId); value.running = false; value.exit_code = 0; return { ...value }; }
      return original(command, args);
    };
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/service-test');
  await page.waitForFunction(() => Boolean(window.__serviceFixture));
  const manager = page.getByRole('dialog', { name: '后台运行' });
  const panel = manager.getByRole('region', { name: '本机服务验证' });
  const launch = async () => {
    await page.evaluate(() => window.__serviceFixture.start());
    if (!await manager.isVisible()) await page.getByRole('button', { name: '后台运行管理', exact: true }).click();
    const row = manager.locator('.background-process').first();
    await row.getByRole('button', { name: '服务验证', exact: true }).click();
    await panel.getByRole('button', { name: /^(检测服务|重新检测)$/ }).waitFor();
    return row;
  };
  await check('启动调用结束不等于服务退出，后台显示真实进程和地址待检测', async () => {
    await launch();
    await panel.getByRole('button', { name: '检测服务', exact: true }).waitFor({ state: 'visible' });
    assert.equal(await panel.getByLabel('服务检测地址').inputValue(), 'http://127.0.0.1:4321/');
    assert.equal(await page.evaluate(() => window.__serviceMock.checks), 0);
    assert.ok(await panel.getByRole('button', { name: '打开预览' }).isDisabled());
    await manager.getByRole('button', { name: '关闭后台运行管理', exact: true }).click();
    await page.getByRole('button', { name: '查看过程', exact: true }).click();
    await page.getByText('进程运行中', { exact: true }).waitFor();
    await page.getByRole('button', { name: '后台运行管理', exact: true }).click();
  });
  await check('检测通过、有限摘要可见且HTML不执行，打开预览真实转发', async () => {
    await panel.getByRole('button', { name: '检测服务', exact: true }).click();
    await panel.getByText('HTTP 检测通过', { exact: true }).waitFor();
    assert.match(await panel.getByLabel('服务响应摘要').textContent(), /<script>/);
    await panel.getByRole('button', { name: '打开预览' }).click();
    await page.waitForFunction(() => window.__serviceMock.opens.length === 1);
    assert.equal(await page.evaluate(() => window.__serviceMock.opens[0].url), 'http://127.0.0.1:4321/');
    await page.screenshot({ path: path.join(output, 'service-ready.png'), fullPage: true });
  });
  await check('改地址立即废弃检测；非法/外网地址不发请求', async () => {
    const before = await page.evaluate(() => window.__serviceMock.checks);
    await panel.getByLabel('服务检测地址').fill('https://example.com/');
    await panel.getByRole('button', { name: '检测服务', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: '本机回环' }).waitFor();
    assert.equal(await page.evaluate(() => window.__serviceMock.checks), before);
    await panel.getByLabel('服务检测地址').fill('http://localhost:4321/health');
    assert.ok(await panel.getByRole('button', { name: '打开预览' }).isDisabled());
  });
  await check('HTTP 503、超时与字符串错误明确失败且可重新检测', async () => {
    await page.evaluate(() => { window.__serviceMock.status = 503; });
    await panel.getByRole('button', { name: '检测服务', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: '503' }).waitFor();
    assert.ok(await panel.getByRole('button', { name: '打开预览' }).isDisabled());
    await page.evaluate(() => { window.__serviceMock.status = null; });
    await panel.getByRole('button', { name: '重新检测', exact: true }).click();
    await panel.getByText(/未收到 HTTP 响应/).waitFor();
    for (const stringError of [false, true]) {
      await page.evaluate(value => { window.__serviceMock.failCheck = true; window.__serviceMock.stringError = value; }, stringError);
      await panel.getByRole('button', { name: '重新检测', exact: true }).click();
      await panel.getByRole('alert').filter({ hasText: stringError ? '本机检测错误' : '超时' }).waitFor();
    }
    await page.evaluate(() => { window.__serviceMock.failCheck = false; window.__serviceMock.stringError = false; window.__serviceMock.status = 200; });
  });
  await check('检测可取消且不停止服务，取消后重试无迟到串写', async () => {
    await page.evaluate(() => { window.__serviceMock.holdCheck = true; });
    await panel.getByRole('button', { name: '重新检测', exact: true }).click();
    await panel.getByRole('button', { name: '取消检测' }).click();
    await panel.getByRole('status').filter({ hasText: '检测已取消' }).waitFor();
    await page.waitForFunction(() => window.__serviceMock.cancels > 0);
    assert.equal(await page.evaluate(() => window.__serviceMock.stops), 0);
    await page.evaluate(() => { window.__serviceMock.holdCheck = false; });
    await panel.getByRole('button', { name: '检测服务', exact: true }).click();
    await panel.getByText('HTTP 检测通过', { exact: true }).waitFor();
  });
  await check('预览失败有明确错误，不把请求当作页面验证通过', async () => {
    for (const stringError of [false, true]) {
      await page.evaluate(value => { window.__serviceMock.failOpen = true; window.__serviceMock.stringError = value; }, stringError);
      await panel.getByRole('button', { name: '打开预览' }).click();
      await panel.getByRole('alert').filter({ hasText: stringError ? '打开错误' : '未找到浏览器' }).waitFor();
    }
    await page.evaluate(() => { window.__serviceMock.failOpen = false; window.__serviceMock.stringError = false; });
  });
  await check('确认停止前可取消，确认后停止与退出码、计数一致', async () => {
    const row = manager.locator('.background-process').first();
    await row.getByRole('button', { name: '停止进程', exact: true }).click();
    await manager.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__serviceMock.stops), 0);
    await row.getByRole('button', { name: '停止进程', exact: true }).click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.locator('.background-history > summary').click();
    await row.getByText('已退出', { exact: true }).waitFor();
    await row.getByRole('button', { name: '进程详情', exact: true }).click();
    await row.locator('.background-process-details').getByText('0', { exact: true }).waitFor();
    assert.ok(await panel.getByRole('button', { name: '打开预览' }).isDisabled());
    await manager.getByRole('button', { name: '关闭后台运行管理', exact: true }).click();
    await page.getByText('进程已退出', { exact: true }).waitFor();
    await page.evaluate(() => window.__serviceFixture.history());
    await page.getByText('启动调用已返回', { exact: true }).waitFor();
  });
  await check('无日志地址和日志失败均可手动配置，晚到地址不覆盖手输', async () => {
    await page.evaluate(() => { window.__serviceMock.log = ''; });
    let row = await launch();
    await panel.getByRole('status').filter({ hasText: '未发现本机地址' }).waitFor();
    assert.equal(await panel.getByLabel('服务检测地址').inputValue(), '');
    await row.getByRole('button', { name: '收起验证' }).click();
    await page.evaluate(() => { window.__serviceMock.failLog = true; });
    await row.getByRole('button', { name: '服务验证', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: '无法读取' }).waitFor();
    await row.getByRole('button', { name: '收起验证' }).click();
    await page.evaluate(() => { window.__serviceMock.failLog = false; window.__serviceMock.holdLog = true; });
    await row.getByRole('button', { name: '服务验证', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__serviceMock.releaseLog));
    await panel.getByLabel('服务检测地址').fill('http://127.0.0.1:4321/manual');
    await page.evaluate(() => { window.__serviceMock.holdLog = false; window.__serviceMock.releaseLog(); });
    assert.equal(await panel.getByLabel('服务检测地址').inputValue(), 'http://127.0.0.1:4321/manual');
  });
  await check('进程自然退出使预览失效，后台保留真实失败退出码', async () => {
    await page.evaluate(async () => { const value = [...window.__serviceMock.processes.values()].at(-1); value.running = false; value.exit_code = 7; await window.__serviceFixture.refresh(); });
    await manager.locator('.background-history > summary').click();
    const failed = manager.locator('.background-process[data-state="warning"]');
    await failed.getByText('异常退出', { exact: true }).waitFor();
    await failed.getByRole('button', { name: '进程详情', exact: true }).click();
    await failed.locator('.background-process-details').getByText('7', { exact: true }).waitFor();
    assert.ok(await panel.getByRole('button', { name: '检测服务', exact: true }).isDisabled());
  });
  await check('桌面主题、合理窗口与键盘退出不丢工作草稿', async () => {
    for (const width of [1100, 1440]) for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 960 });
      await page.evaluate(value => { document.getElementById('app').dataset.theme = value; }, theme);
      assert.equal(await manager.evaluate(element => element.scrollWidth <= element.clientWidth), true);
      await page.screenshot({ path: path.join(output, theme + '-' + width + '.png'), fullPage: true });
    }
    await page.keyboard.press('Escape'); await manager.waitFor({ state: 'hidden' });
    assert.equal(await page.getByLabel('工作草稿').inputValue(), '不中断当前对话');
  });
  await check('既有普通操作、阶段和子任务状态不受启动文案调整影响', async () => {
    for (const [kind, status] of [['tool', '已结束'], ['phase', '已记录'], ['subagent', '已回收']]) {
      await page.evaluate(value => window.__serviceFixture.entry(value), kind);
      await page.locator('.development-entry-status').getByText(status, { exact: true }).waitFor();
    }
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  await page?.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => undefined);
} finally {
  if (page) await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
  console.log(JSON.stringify({ status: report.status, checks: report.checks.length, failure: report.failure, output }));
}
