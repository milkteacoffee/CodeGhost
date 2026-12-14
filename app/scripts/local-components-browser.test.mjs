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
const output = path.join(environment.repositoryRoot, '.dgb-local', 'local-components-20261102', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '实际设置弹窗和输入区组件、隔离浏览器、合成原生传输；非真实桌面或已安装LSP验收',
  checks: [], pageErrors: [], consoleErrors: [], externalRequests: [], screenshots: [], cleanup: {} };
let server, browser, context, page;
const check = async (name, action) => {
  try { await action(); report.checks.push({ name, status: 'passed' }); }
  catch (error) { report.checks.push({ name, status: 'failed', error: String(error) }); throw error; }
};
const capture = async name => {
  const filename = name + '.png';
  await page.screenshot({ path: path.join(output, filename), fullPage: true });
  report.screenshots.push(filename);
};
const settings = () => page.evaluate(() => window.__componentView.settings());
const local = () => page.getByRole('region', { name: '本机组件自动配置', exact: true });
const refresh = async () => {
  await local().getByRole('button', { name: '重新识别本机组件', exact: true }).click();
  await local().getByRole('button', { name: '重新识别本机组件', exact: true }).waitFor();
};

try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/local-components-preview', async (_request, response, next) => {
    try {
      const html = await server.transformIndexHtml('/local-components-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module" src="/src/__tests__/local-components.browser.tsx"></script></html>');
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(() => {
    const disk = new Map([['codeghost.settings.advanced.v1', 'true']]);
    const fixture = { disk, calls: [], missing: false, fail: false, moved: false, hold: false, disconnectFailure: false, pending: [], unknown: [] };
    window.__componentIpc = fixture;
    const invoke = async (command, args = {}) => {
      fixture.calls.push({ command, args });
      if (command === 'persistent_kv_migrate_secrets') return null;
      if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
      if (command === 'persistent_kv_set') { disk.set(args.key, args.value); return null; }
      if (command === 'persistent_kv_remove') { disk.delete(args.key); return null; }
      if (command === 'plugin:event|listen') return 1;
      if (command === 'plugin:event|unlisten') return null;
      if (command === 'list_project_skills' || command === 'mcp_list_servers') return [];
      if (command === 'get_system_resources') return { agentMemoryLimitBytes: 4294967296, systemMemoryTotalBytes: 17179869184 };
      if (command === 'lsp_disconnect_all') { if (fixture.disconnectFailure) throw Error('合成停止失败'); return null; }
      if (command === 'discover_project_check_report') return { checks: [], unavailable: [] };
      if (command === 'discover_local_components') {
        if (fixture.hold) await new Promise(resolve => fixture.pending.push(resolve));
        if (fixture.fail) throw Error('合成识别失败');
        return { workspacePath: args.workspacePath ?? '', checkedDirectories: 4, omittedDirectories: 1,
          warnings: ['合成扫描范围：原129个候选目录，仅检查前128个，省略1个；未发现不代表未安装'], components: [
          { id: 'node', name: 'Node.js', kind: 'runtime', command: 'node', args: [], extensions: [], source: 'bundled' },
          { id: 'java', name: 'Java', kind: 'runtime', command: 'C:/Java/bin/java.exe', args: [], extensions: [], source: 'local' },
          { id: 'typescript-language-server', name: 'TypeScript / JavaScript', kind: 'languageServer',
            command: fixture.missing ? null : (fixture.moved ? 'D:/工具 空格/typescript-language-server.cmd' : 'C:/tools/typescript-language-server.cmd'),
            args: ['--stdio'], extensions: ['.ts', '.tsx'], source: fixture.missing ? null : 'local' },
          { id: 'jdtls', name: 'Java LSP', kind: 'languageServer', command: null, args: [], extensions: ['.java'], source: null },
        ] };
      }
      fixture.unknown.push(command); throw Error('禁止未声明调用：' + command);
    };
    window.__TAURI__ = { core: { invoke } }; window.__TAURI_INTERNALS__ = { invoke };
  });
  page = await context.newPage(); page.setDefaultTimeout(10_000);
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') report.consoleErrors.push(message.text()); });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/local-components-preview');
  await page.getByRole('tab', { name: '代码智能', exact: true }).click();
  await local().getByText('已自动配置 · 按需启动验证', { exact: false }).waitFor();
  await check('打开代码智能即识别并持久配置，实际服务器列表同步，无需手工添加', async () => {
    const state = await settings();
    assert.equal(state.languageServers.length, 1);
    assert.equal(state.languageServers[0].enabled, true);
    assert.equal(await page.getByLabel('语言服务器启动程序', { exact: true }).inputValue(), 'C:/tools/typescript-language-server.cmd');
    assert.equal(await page.evaluate(() => window.__componentIpc.calls.filter(call => call.command === 'discover_local_components').length), 1);
    assert.equal(await page.evaluate(() => JSON.parse(window.__componentIpc.disk.get('codeghost.agent-settings.v1')).languageServers.length), 1);
    assert.match(await local().textContent(), /Java LSP.*未发现/);
    assert.match(await local().textContent(), /省略1个；未发现不代表未安装/);
  });
  await capture('settings-dark');
  await check('停用选择经重复扫描仍保留，删除条目不被自动复活，可明确恢复', async () => {
    await page.getByRole('switch', { name: '启用语言服务器', exact: true }).click();
    await refresh();
    assert.equal((await settings()).languageServers[0].enabled, false);
    await page.getByRole('button', { name: '删除语言服务器', exact: true }).click();
    await refresh();
    assert.equal((await settings()).languageServers.length, 0);
    await page.getByRole('button', { name: '恢复已忽略的自动配置（1）', exact: true }).click();
    await page.getByLabel('语言服务器启动程序', { exact: true }).waitFor();
    assert.equal((await settings()).languageServers[0].enabled, true);
  });
  await check('组件消失显示不可用，重新出现更新路径；发现失败显示错误而非配置成功', async () => {
    await page.evaluate(() => { window.__componentIpc.missing = true; }); await refresh();
    await page.getByText('自动组件暂不可用 · 请刷新本机组件', { exact: true }).waitFor();
    assert.equal((await settings()).languageServers[0].autoDetected.available, false);
    await page.evaluate(() => { window.__componentIpc.missing = false; window.__componentIpc.moved = true; }); await refresh();
    assert.equal(await page.getByLabel('语言服务器启动程序', { exact: true }).inputValue(), 'D:/工具 空格/typescript-language-server.cmd');
    await page.evaluate(() => { window.__componentIpc.fail = true; }); await refresh();
    assert.match(await local().getByRole('alert').textContent(), /识别失败/);
    await page.evaluate(() => { window.__componentIpc.fail = false; }); await refresh();
  });
  await check('手改命令保留连续输入焦点并转为手动，刷新不覆盖', async () => {
    const command = page.getByLabel('语言服务器启动程序', { exact: true });
    await command.fill('D:/custom/lsp.exe');
    await command.press('End'); await command.pressSequentially('-manual');
    assert.equal(await command.inputValue(), 'D:/custom/lsp.exe-manual');
    await refresh();
    assert.equal(await command.inputValue(), 'D:/custom/lsp.exe-manual');
    assert.equal((await settings()).languageServers[0].autoDetected, undefined);
  });
  await check('开关关闭不执行扫描，重新开启不覆盖手动配置', async () => {
    const toggle = local().getByRole('checkbox');
    const count = await page.evaluate(() => window.__componentIpc.calls.filter(call => call.command === 'discover_local_components').length);
    await toggle.uncheck();
    await local().getByText('本机组件自动识别已关闭；手动配置仍保留。').waitFor();
    assert.equal(await page.evaluate(() => window.__componentIpc.calls.filter(call => call.command === 'discover_local_components').length), count);
    await toggle.check();
    await local().getByRole('button', { name: '重新识别本机组件' }).waitFor();
    assert.equal(await page.getByLabel('语言服务器启动程序', { exact: true }).inputValue(), 'D:/custom/lsp.exe-manual');
  });
  await check('关闭自动路由时停止进程失败明确告警，不回滚用户的关闭选择', async () => {
    await page.evaluate(() => { window.__componentIpc.disconnectFailure = true; });
    await local().getByRole('checkbox').uncheck();
    await local().getByRole('alert').waitFor();
    assert.match(await local().getByRole('alert').textContent(), /自动路由已关闭/);
    assert.equal((await settings()).autoDetectLocalComponents, false);
    await page.evaluate(() => { window.__componentIpc.disconnectFailure = false; });
    await local().getByRole('checkbox').check();
    await local().getByRole('button', { name: '重新识别本机组件' }).waitFor();
  });
  await check('深浅简约主题与最小桌面窗口不溢出，路径完整换行', async () => {
    for (const [theme, width] of [['light', 1440], ['minimal', 1440], ['dark', 1024]]) {
      await page.setViewportSize({ width, height: 960 });
      await page.locator('#app').evaluate((element, value) => { element.dataset.theme = value; }, theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await local().scrollIntoViewIfNeeded(); await capture('settings-' + theme + '-' + width);
    }
  });
  await check('输入区显示项目语言与本机配置分层，不把Java文件当成Java语义已就绪', async () => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => window.__componentView.setModal(false));
    const summary = page.locator('.project-language-status > summary');
    await summary.click();
    assert.match(await page.locator('.project-language-status-panel').textContent(), /项目语言来自文件索引，不代表本机已安装/);
    assert.match(await summary.textContent(), /项目语言：Java \+ Shell \+ 其他 .bat/);
    assert.match(await page.locator('.project-language-status-panel').textContent(), /另 1 项未发现/);
    const bounds = await page.locator('.project-language-status-panel').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1440 && bounds.y + bounds.height <= 960);
    await capture('composer-status');
  });
  await check('未执行安装或项目脚本，未访问真实数据或外部网络', async () => {
    assert.deepEqual(await page.evaluate(() => window.__componentIpc.unknown), []);
    assert.equal(await page.evaluate(() => window.__componentIpc.calls.some(call => ['exec_command', 'mcp_connect', 'lsp_definition'].includes(call.command))), false);
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.externalRequests, []);
  });
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error);
  if (page) { await capture('failed'); report.calls = await page.evaluate(() => window.__componentIpc?.calls); }
  throw error;
} finally {
  if (context) { await context.close(); report.cleanup.context = 'closed'; }
  if (browser) { await browser.close(); report.cleanup.browser = 'closed'; }
  if (server) { await server.close(); report.cleanup.server = 'closed'; }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify({ output, ...report }, null, 2) + String.fromCharCode(10));
}
