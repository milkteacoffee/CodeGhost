import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const output = path.resolve(environment.repositoryRoot, '.dgb-local/context-memory-20261106/browser-' + Date.now());
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const report = { status: 'running', scope: '真实记忆设置与上下文组件/隔离浏览器/合成原生KV；无真实Provider、用户数据或移动端验收',
  checks: [], errors: [], external: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/.dgb-local/**'] } } });
  server.middlewares.use('/memory-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/memory-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/memory-continuity.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.addInitScript(() => {
    const fixture = { disk: new Map(), failRead: false, failWrite: false };
    window.__memoryBackend = fixture;
    const invoke = async (command, args = {}) => {
      if (command === 'persistent_kv_list') return [...fixture.disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') { if (fixture.failRead) throw '合成磁盘读取失败'; return fixture.disk.get(args.key) ?? null; }
      if (command === 'persistent_kv_migrate_secrets') return 0;
      if (command === 'persistent_kv_set') { fixture.disk.set(args.key, args.value); return; }
      if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
        if (fixture.failWrite) throw '合成磁盘写入失败';
        const currentValue = fixture.disk.get(args.key) ?? null;
        if (currentValue !== args.expected || (args.guards ?? []).some(guard => (fixture.disk.get(guard.key) ?? null) !== guard.expected)) return { swapped: false, currentValue };
        if (args.value === null) fixture.disk.delete(args.key); else fixture.disk.set(args.key, args.value);
        return { swapped: true, currentValue: args.value };
      }
      if (command === 'plugin:event|listen') return 1;
      if (command === 'plugin:event|unlisten') return null;
      throw '未授权的夹具命令 ' + command;
    };
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1 };
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/memory-preview');
  const button = name => page.getByRole('button', { name, exact: true });
  const enabled = page.getByLabel('自动记录单日记忆', { exact: true });
  await enabled.waitFor();
  await check('今日分组、历史日查看与上下文解释', async () => {
    await button('查看上下文用量').click();
    await page.getByLabel('永久与单日记忆状态').waitFor();
    assert.match(await page.getByLabel('上下文用量明细').innerText(), /不是累计账单/);
    assert.match(await page.getByLabel('上下文用量明细').innerText(), /个人永久 0 条 \/ 项目永久 1 条 \/ 单日 2 条/);
    await page.screenshot({ path: path.join(output, 'context.png') });
    await button('收起上下文用量').click();
    await page.getByLabel('单日记忆日期').click();
    const yesterday = await page.evaluate(() => { const now = new Date(); now.setDate(now.getDate() - 1); return now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0'); });
    await page.getByRole('option', { name: yesterday, exact: true }).click();
    await page.getByText(/当前日期 1 条/).waitFor();
    await page.getByLabel('单日记忆日期').click();
    await page.getByRole('option', { name: await page.evaluate(() => window.__memoryHarness.day), exact: true }).click();
  });
  await check('关闭/重开自动日记，设置生效且不清除既有记录', async () => {
    await enabled.uncheck(); await page.waitForFunction(() => window.__memoryBackend.disk.get('codeghost.daily-memory-enabled.v1') === 'false');
    await button('刷新记录').click(); await page.getByText(/当前日期 2 条/).waitFor();
    await enabled.check(); await page.waitForFunction(() => window.__memoryBackend.disk.get('codeghost.daily-memory-enabled.v1') === 'true');
  });
  await check('编辑确认永久记忆、个人/项目范围及取消草稿', async () => {
    await page.locator('details.custom-skill-card summary').first().click();
    await button('整理为永久记忆').first().click();
    await page.getByLabel('新永久记忆标题').fill('永久认证约定');
    await page.getByLabel('新永久记忆正文').fill('认证页面保持蓝色');
    await button('确认保存永久记忆').click(); await page.getByLabel('永久保存回调次数').filter({ hasText: '1' }).waitFor();
    await button('整理为永久记忆').first().click();
    await page.getByLabel('新永久记忆标题').fill('个人偏好'); await page.getByLabel('新永久记忆正文').fill('提交说明用中文');
    await page.getByLabel('跨项目个人记忆（不勾选仅当前项目）').check();
    await button('确认保存永久记忆').click(); await page.getByLabel('永久保存回调次数').filter({ hasText: '2' }).waitFor();
    await button('整理为永久记忆').first().click(); await button('取消').click();
    assert.equal(await page.getByLabel('新永久记忆正文').count(), 0);
  });
  await check('写入失败可见、保留草稿并允许重试', async () => {
    await button('整理为永久记忆').first().click();
    await page.getByLabel('新永久记忆标题').fill('失败重试'); await page.getByLabel('新永久记忆正文').fill('明确保存内容');
    await page.evaluate(() => { window.__memoryBackend.failWrite = true; });
    await button('确认保存永久记忆').click(); await page.getByRole('alert').waitFor();
    assert.equal(await page.getByLabel('新永久记忆正文').inputValue(), '明确保存内容');
    await page.evaluate(() => { window.__memoryBackend.failWrite = false; });
    await button('确认保存永久记忆').click(); await page.getByLabel('永久保存回调次数').filter({ hasText: '3' }).waitFor();
    await page.evaluate(() => { window.__memoryBackend.failRead = true; });
    await button('刷新记录').click(); await page.getByRole('alert').waitFor();
    await page.evaluate(() => { window.__memoryBackend.failRead = false; }); await button('刷新记录').click();
  });
  await check('二次确认删除、目录切换隔离与空态', async () => {
    await button('删除摘录').first().click(); await button('确认删除此条').click();
    await page.getByText(/当前日期 1 条/).waitFor();
    await page.evaluate(() => window.__memoryHarness.workspaceChange('D:/fixture/other'));
    await page.getByText('暂无记录', { exact: true }).first().waitFor();
    await page.evaluate(() => window.__memoryHarness.workspaceChange(''));
    await page.getByText(/选择会话工作区后/).waitFor();
    await page.evaluate(() => window.__memoryHarness.workspaceChange(window.__memoryHarness.workspace));
    await page.getByText(/当前日期 1 条/).waitFor();
    await page.screenshot({ path: path.join(output, 'settings.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
  await check('上下文空态/恢复/降级/媒体/关闭交互均保持真实含义', async () => {
    for (const [variant, expected] of [['empty', '尚无请求'], ['restored', '已保存对话'],
      ['estimated', '本地估算，不是累计'], ['failed', '上次整理未完成'], ['generation', '合成读取降级'],
      ['recorded', '输入 5K / 输出 1K（含估算）'], ['no-messages', '累计折叠 0 条消息']]) {
      await page.evaluate(value => window.__memoryHarness.variant(value), variant);
      await button('查看上下文用量').click();
      await page.getByLabel('上下文用量明细').waitFor();
      assert.ok((await page.getByLabel('上下文用量明细').innerText()).includes(expected));
      await page.getByLabel('上下文用量明细').press('Escape');
      assert.equal(await page.getByLabel('上下文用量明细').count(), 0);
    }
    await page.evaluate(() => window.__memoryHarness.variant('normal'));
    await button('查看上下文用量').click(); await page.getByRole('heading', { level: 2 }).click();
    assert.equal(await page.getByLabel('上下文用量明细').count(), 0);
    await button('查看上下文用量').click(); await button('调整上下文上限').click();
    assert.equal(await page.getByLabel('上下文用量明细').count(), 0);
  });
  report.coverage = 'coverage-v8.json';
  await writeFile(path.join(output, report.coverage), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error); if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close(); console.log(output);
}
