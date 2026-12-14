import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_CODE_IDE_EVIDENCE || fileURLToPath(new URL('../../.dgb-local/code-console-20261204/ide-console', import.meta.url)));
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const original = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = original.slice(original.indexOf('function backend()'), original.indexOf('\nconst sample')).trim();
assert.ok(backend.endsWith('}'));

// 合成宿主只提供隔离回执；实际原生索引和本地配置另行验证。
function supplement() {
  const f = window.__fixture, old = window.codeghostPost;
  Object.assign(f.snapshot, { supportsCodeIntelligence: true, supportsSync: true, sessionId: 'console-session' });
  f.configuration.syncRevision = 'sync-one';
  f.syncRevision = 'sync-one';
  f.lsp = { revision: 'lsp-one', languageServers: [] };
  f.code = { workspacePath: f.snapshot.workspace, networkRequests: 0, vectorAvailable: false,
    index: { workspace_path: f.snapshot.workspace, files: 0, lines: 0, symbols: 0, changed_files: 0, last_updated_ms: 0 },
    policy: { algorithm: 'keyword', deduplicate: true, threshold: 0, ignoreRules: '.env\nnode_modules/' },
    policyRevision: 'policy-one', frameworks: [] };
  window.codeghostPost = message => {
    const reply = (data, error = '') => f.events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'inspect' && message.operation === 'sync') {
      f.calls.push(message);
      f.snapshot.querying = true;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
      setTimeout(() => {
        reply({ configurationRevision: f.syncRevision, sessionRevision: '', deleted: false, running: false });
        f.snapshot.querying = false;
        window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
      }, 80);
      return;
    }
    if (message.type === 'inspect' && message.operation === 'configuration' && message.payload?.action === 'refreshModels') {
      f.calls.push(message);
      if (f.failCatalog) { f.failCatalog = false; reply(null, '独立目录服务暂不可用'); return; }
      reply(f.configuration); return;
    }
    if (message.type === 'inspect' && message.operation === 'workspace') {
      const input = message.payload;
      if (input?.action === 'codeWorkspace') {
        f.calls.push(message);
        if (input.command === 'rebuild') Object.assign(f.code, {
          index: { ...f.code.index, files: 3, lines: 80, symbols: 7, last_updated_ms: 1,
            languages: [{ language: 'TypeScript', files: 3, symbols: 7, support: 'exact', heuristic_files: 0, limited_files: 0 }] }, frameworks: ['React'] });
        reply(f.code); return;
      }
      if (input?.action === 'languageServers') { f.calls.push(message); if(f.failLspRead){f.failLspRead=false;reply(null,'独立读取失败');}else reply(f.lsp); return; }
      if (input?.action === 'saveLanguageServers') {
        f.calls.push(message);
        if (f.failLsp) { f.failLsp = false; reply(null, '独立保存失败，草稿保留'); return; }
        if (input.revision !== f.lsp.revision) { reply(null, '配置已变化'); return; }
        f.lsp = { revision: f.lsp.revision + '-next', languageServers: input.servers }; reply(f.lsp); return;
      }
    }
    old(message);
  };
}
const server = createServer(async (req, res) => {
  const name = req.url === '/workbench.js.map' ? 'workbench.js.map' : 'index.html';
  res.setHeader('Content-Type', name.endsWith('.map') ? 'application/json' : 'text/html; charset=utf-8');
  res.end(await readFile(path.join(web, name)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { status: 'running', checks: [], errors: [], external: [], scope: '真实插件React和合成宿主，未访问个人配置或模型' };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 420, height: 900 }, reducedMotion: 'reduce' });
await context.route('**/*', route => {
  if (new URL(route.request().url()).origin === origin) return route.continue();
  report.external.push(route.request().url()); return route.abort();
});
await context.addInitScript({ content: '(' + backend + ')();(' + supplement.toString() + ')();' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
page.on('pageerror', error => report.errors.push(error.message));
await page.coverage.startJSCoverage({ resetOnNavigation: false });
try {
  await page.goto(origin);
  await page.getByRole('button', { name: '执行模型', exact: true }).waitFor();
  await page.getByRole('textbox', {name:'任务输入框',exact:true}).fill('插件共用编辑器输入');
  const dragged=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['fixture'],'fixture.txt',{type:'text/plain'}));return data;});
  await page.locator('.ide-composer').dispatchEvent('dragover',{dataTransfer:dragged});
  await page.locator('.ide-composer').dispatchEvent('dragleave');
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.operation === 'configuration'));
  const initial = await page.evaluate(() => window.__fixture.calls.filter(call => call.operation === 'configuration').length);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.operation === 'sync'));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(call => call.operation === 'configuration').length), initial);
  await page.evaluate(() => {
    const f = window.__fixture;
    f.syncRevision = 'sync-two'; f.configuration.syncRevision = 'sync-two';
    f.configuration.providers[0].name = '另一端更新的供应商';
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(count => window.__fixture.calls.filter(call => call.operation === 'configuration').length > count, initial);
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.type === 'model'));
  report.checks.push('初始同步不重复读取配置；查询快照切换不会丢弃另一端配置更新的回执');

  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('button', { name: '刷新供应商', exact: true }).click();
  await page.getByRole('button', { name: '刷新模型目录', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.payload?.action === 'refreshModels'));
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.__fixture.failCatalog=true;});
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('button', { name: '刷新模型目录', exact: true }).click();
  await page.getByText('独立目录服务暂不可用',{exact:true}).waitFor();await page.keyboard.press('Escape');
  report.checks.push('插件实际模型浮层通过宿主发送本地供应商刷新与显式目录刷新');

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.evaluate(()=>{window.__fixture.failLspRead=true;});
  await page.getByRole('button', { name: '代码智能', exact: true }).click();
  await page.getByRole('button',{name:'重试读取',exact:true}).click();
  const consolePanel = page.getByLabel('代码智能控制台', { exact: true });
  await consolePanel.getByRole('button', { name: /代码库索引/ }).waitFor();
  assert.deepEqual(await consolePanel.locator('.settings-disclosure-trigger').evaluateAll(items => items.map(item => item.getAttribute('aria-expanded'))), ['false', 'false', 'false', 'false']);
  await consolePanel.getByRole('button', { name: /代码库索引/ }).click();
  await consolePanel.getByRole('button', { name: '重建索引', exact: true }).click();
  await consolePanel.getByText('可检索 · 按需同步', { exact: true }).waitFor();
  await consolePanel.getByRole('button', { name: /代码库体检/ }).click();
  await consolePanel.getByRole('img', { name: '已索引文件的语言占比' }).waitFor();
  report.checks.push('插件代码智能入口复用共享折叠组件，正确传递项目与索引操作');

  await page.getByRole('button', { name: /语言服务器与 MCP/ }).click();
  await page.getByRole('button', { name: '添加语言服务器', exact: true }).click();
  await page.getByRole('textbox', { name: '语言服务器名称', exact: true }).fill('隔离测试LSP');
  await page.getByRole('textbox', { name: '语言服务器启动程序', exact: true }).fill('node');
  await page.getByRole('textbox', { name: '匹配的文件扩展名', exact: true }).fill('.ts');
  await page.getByRole('switch', { name: '启用 隔离测试LSP', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.lsp.languageServers[0]?.enabled === true);
  await page.evaluate(() => { window.__fixture.failLsp = true; });
  await page.getByRole('textbox', { name: '语言服务器启动参数', exact: true }).fill('--stdio');
  await page.getByRole('textbox', { name: '语言服务器启动参数', exact: true }).blur();
  await page.getByRole('button', { name: '重试保存语言服务器', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.lsp.languageServers[0]?.args === '--stdio');
  await page.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();
  await page.getByText('插件的语言服务器随任务进程运行，空闲查询不能观测另一进程；执行期间请在进程页查看。配置与PC共用。',{exact:true}).waitFor();
  report.checks.push('插件LSP配置自动保存沿用修订，失败后草稿可重试且不伪造运行状态');

  await consolePanel.getByRole('button',{name:/上下文引擎策略/}).click();
  for (const width of [300, 500]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    assert.ok(await consolePanel.locator('.setting-card-copy').filter({hasText:'相关度阈值'}).evaluate(element=>element.getBoundingClientRect().width>=100),'阈值说明必须有可阅读宽度');
    assert.ok(await page.locator('.code-language-servers .settings-disclosure-trigger > span').evaluateAll(elements=>elements.every(element=>element.getBoundingClientRect().width>=64)),'插件LSP名称不能竖排');
    await page.locator('.code-language-servers').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, 'plugin-console-' + width + '.png') });
  }
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.checks.push('真实插件设置在300/500px内无横向溢出，无页面异常或外部资源请求');
  await page.getByRole('button',{name:'管理 MCP 连接器',exact:true}).click();
  for(const name of ['工作副本','钩子','进程'])await page.getByRole('button',{name,exact:true}).click();
  await page.getByRole('button',{name:'返回对话',exact:true}).click();
  await page.evaluate(()=>{const f=window.__fixture;f.snapshot.supportsCodeIntelligence=false;window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));});
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:'代码智能',exact:true}).click();
  await page.getByText('需要更新本地核心',{exact:true}).waitFor();
  report.checks.push('旧核心仅限制新增代码智能入口，其他设置与已有对话仍保留');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error);
  await page.screenshot({ path: path.join(output, 'failure.png') }); process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await browser.close(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
