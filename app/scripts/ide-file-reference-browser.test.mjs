import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_REFERENCE_EVIDENCE || '../.dgb-local/project-reference-20261206/browser');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();
const report = { status: 'running', checks: [], errors: [], external: [], scope: '实际React与Chrome，宿主引用事件为合成夹具；真实IDE动作另验' };
const server = createServer(async (_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, context;
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  context = await browser.newContext({ viewport: { width: 420, height: 920 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript({ content: '(' + backend + ')();' });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin);
  const input = page.getByRole('textbox', { name: '任务输入框', exact: true });
  await input.fill('保留我正在输入的需求');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.locator('.ide-history').waitFor();
  const reference = async paths => page.evaluate(paths => {
    const fixture = window.__fixture;
    fixture.snapshot.references.push(...paths);
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
    fixture.events([{ type: 'contextAdded', paths }]);
  }, paths);
  await reference(['src/含空格 file.ts', 'data']);
  await input.waitFor();
  const expected = '保留我正在输入的需求\n引用本地路径："src/含空格 file.ts"\n引用本地路径："data"\n';
  assert.equal(await input.inputValue(), expected);
  await input.evaluate(field => new Promise((resolve, reject) => requestAnimationFrame(() => document.activeElement === field ? resolve() : reject(Error('未聚焦输入框')))));
  assert.equal(await page.locator('.ide-history').count(), 0);
  report.checks.push('从历史返回当前输入区，保留最新草稿并追加文件/目录路径、获得焦点');
  await reference([]);
  assert.equal(await input.inputValue(), expected);
  report.checks.push('重复引用的空增量不重复追加文本');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.locator('.ide-settings').waitFor();
  await reference(['src/<example>".tsx']);
  await input.waitFor();
  assert.equal(await input.inputValue(), expected + '引用本地路径："src/<example>\\\".tsx"\n');
  assert.equal(await page.locator('.ide-settings').count(), 0);
  assert.equal(await page.locator('example').count(), 0);
  report.checks.push('从设置返回输入区，特殊文件名保持纯文本');
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  assert.equal(await page.locator('.ide-context-item').count(), 3);
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), 0);
  report.checks.push('结构化上下文同步可见且不会自动发送');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  await page.screenshot({ path: path.join(output, 'project-file-reference.png') });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; throw error; }
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close();
  await browser?.close();
  server.closeAllConnections(); server.close();
}
console.log(JSON.stringify(report));
