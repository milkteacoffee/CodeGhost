import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

function batchBackend() {
  window.__CODEGHOST_TEST__ = true;
  const fixture = { requests: [], reads: [] };
  window.__batchRead = fixture;
  const originalInvoke = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (command, args = {}) => {
    if (command === 'get_api_key') { return 'synthetic-batch-key'; }
    if (command === 'read_project_instructions') { return []; }
    if (command === 'list_configured_providers') { return args.providerIds.map(id => ({ id, has_key: id === 'oneapi' })); }
    if (command === 'read_file') {
      if (args.workspacePath !== 'D:/fixture/interaction-project') { throw new Error('工作区未绑定'); }
      fixture.reads.push(args.path);
      if (args.path === 'src/main/plans') { return { success: false, error: 'READ_FILE_IS_DIRECTORY: 请先list_dir' }; }
      if (args.path === 'missing.ts') { return { success: false, error: 'File not found' }; }
      return { success: true, data: args.path === 'a.ts' ? 'export const first = 1;' : 'export const second = 2;' };
    }
    return originalInvoke(command, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke;
  window.__TAURI__.core.invoke = invoke;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    if (!String(input).startsWith('https://batch.example.test/')) { return originalFetch(input, options); }
    const body = JSON.parse(String(options.body));
    fixture.requests.push(body);
    const calls = [{ name: 'read_file', arguments: { path: 'src/main/plans' } }, { name: 'read_files', arguments: { files: [{ path: 'a.ts' }, { path: 'missing.ts' }, { path: 'b.ts' }] } }];
    const delta = fixture.requests.length === 1 ? { tool_calls: calls.map((call, index) => ({ index, id: 'batch-ui-' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
      : { content: '项目阅读完成：已读取 a.ts 和 b.ts；missing.ts 不存在，目录需先浏览。没有修改任何文件。' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 200, completion_tokens: 50 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
}

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'batch-file-read-20261103', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell/Chat浏览器，合成模型和原生IPC，无真实凭据或付费请求', checks: [], errors: [], external: [] };
let server, browser, context, page;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), cacheDir: path.join(output, 'vite-cache'), appType: 'custom', plugins: [react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/batch-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/batch-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/batch-file-read.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  report.origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (route.request().url().startsWith(report.origin)) { return route.continue(); }
    report.external.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(batchBackend);
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(report.origin + '/batch-preview');
  await page.locator('#chatInput').fill('阅读一下这个项目，看看你对这个项目的理解');
  await page.locator('#chatInput').press('Enter');
  await page.getByText('项目阅读完成：已读取 a.ts 和 b.ts；missing.ts 不存在，目录需先浏览。没有修改任何文件。', { exact: true }).waitFor();
  const model = await page.evaluate(() => window.__batchRead);
  assert.equal(model.requests.length, 2);
  assert.equal(model.reads.length, 4);
  const exchange = JSON.stringify(model.requests[1]);
  assert(exchange.includes('first') && exchange.includes('second') && exchange.includes('missing.ts') && exchange.includes('READ_FILE_IS_DIRECTORY'));
  report.checks.push('真实输入框发起阅读，批量及单文件同轮返回；部分失败不阻断后续总结');
  const open = page.getByRole('button', { name: '查看过程', exact: true });
  if (await open.count()) { await open.click(); }
  await page.getByText('批量读取文件', { exact: true }).waitFor();
  await page.locator('.development-activity').getByText(/批量读取 2\/3 个文件，1 个失败/).waitFor();
  const activity = await page.locator('.development-activity').innerText();
  assert(activity.includes('本轮完成') && activity.includes('2 次失败'));
  assert(!activity.includes('本轮失败') && !activity.includes('本轮已中断'));
  await page.getByText('目标是目录而不是文件；请先浏览目录，再批量读取其中的文件', { exact: true }).waitFor();
  report.checks.push('执行记录保留2次工具失败与逐文件计数，目录原因可见；最终总结没有被误判为整轮失败');
  for (const width of [1440, 1100]) {
    await page.setViewportSize({ width, height: width === 1440 ? 960 : 800 });
    await page.screenshot({ path: path.join(output, 'batch-read-' + width + '.png'), fullPage: true, animations: 'disabled' });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  report.checks.push('两个桌面窗口执行记录可见，无文档横向溢出');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  await page?.screenshot({ path: path.join(output, 'failure.png'), fullPage: true, animations: 'disabled' }).catch(() => {});
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
