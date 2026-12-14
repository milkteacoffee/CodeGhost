import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
assert.ok(process.env.CODEGHOST_SYNTAX_EVIDENCE, '必须指定独立证据目录');
const output = path.resolve(env.repositoryRoot, process.env.CODEGHOST_SYNTAX_EVIDENCE);
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: 'PC实际预览与两类Diff组件，合成源码；非真实业务工程或桌面', checks: [], errors: [], colors: [] };
let browser, server, page;
try {
  await build({ root: env.appRoot, envDir: false, publicDir: false, configFile: false, logLevel: 'warn',
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'), sourcemap: true,
      lib: { entry: path.join(env.appRoot, 'src/__tests__/syntax-colors.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' } } });
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end('<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'); return; }
    if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
    try { response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(await readFile(path.join(output, 'web', name.slice(1)))); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const code = page.locator('.cg-code-source code');
  await code.locator('.hljs-attr').first().waitFor();
  for (const theme of ['github', 'one-dark', 'dracula']) {
    await page.getByLabel('代码主题').selectOption(theme);
    const colors = await code.evaluate(element => Object.fromEntries(['.hljs-attr', '.hljs-string', '.cg-syntax-punctuation,.hljs-punctuation'].map(selector =>
      [selector, getComputedStyle(element.querySelector(selector)).color])));
    assert.equal(new Set(Object.values(colors)).size, 3);
    report.colors.push({ theme, ...colors });
    report.checks.push(theme + '主题JSON键、字符串、标点实际颜色不同');
  }
  await page.getByLabel('代码主题').selectOption('github');
  await page.screenshot({ path: path.join(output, 'json-and-inline-diff.png') });
  for (const selector of ['.task-diff-code', '.diff-code']) {
    const diff = page.locator(selector);
    const marked = await diff.locator('.cg-diff-changed').allTextContents();
    assert.deepEqual(marked, ['old🙂', '2', 'new🙃', '5']);
    assert.notEqual(await diff.locator('.cg-diff-changed').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.ok((await diff.innerText()).includes('const name = "old🙂", count = 42;'));
    report.checks.push(selector + '只标记修改字符，保留完整原文与行号');
  }
  await page.getByRole('button', { name: '消息代码' }).click();
  const message = page.locator('.response-code-block');
  await message.locator('.hljs-attr').first().waitFor();
  const messageColors = await message.evaluate(el => ['.hljs-attr', '.hljs-string'].map(selector => getComputedStyle(el.querySelector(selector)).color));
  assert.notEqual(...messageColors); report.checks.push('消息代码同样分开键值颜色');
  await page.getByRole('button', { name: '消息代码' }).click();
  const files = ['index.js', 'index.ts', 'main.py', 'Main.java', 'query.sql', 'index.html', 'index.css', 'README.md', 'index.php', 'config.yaml', 'init.bat', 'setup.cmd', 'gii'];
  for (const name of files) {
    await page.getByLabel('文件样例').selectOption(name);
    if (name === 'index.html' || name === 'README.md') await page.getByRole('button', { name: '源码', exact: true }).click();
    await code.locator('span').first().waitFor();
    assert.ok(await code.locator('[class*="hljs-"]').count());
    report.checks.push(name + '实际预览显式着色');
    if (name === 'init.bat') {
      const colors = await code.evaluate(el => ['.hljs-built_in', '.hljs-comment', '.hljs-string'].map(selector => getComputedStyle(el.querySelector(selector)).color));
      assert.equal(new Set(colors).size, 3);
      report.checks.push('Batch命令、注释、字符串实际颜色不同');
    }
    if (name === 'gii') assert.match(await page.locator('.cg-file-page-language').textContent(), /PHP/);
  }
  await page.getByLabel('文件样例').selectOption('unknown.xyz');
  await code.waitFor(); assert.match(await code.textContent(), /<script>/);
  assert.equal(await code.locator('script').count(), 0);
  assert.equal(await page.evaluate(() => window.unsafeExecuted), undefined);
  report.checks.push('未知格式转义并保留原文');
  await page.getByLabel('文件样例').selectOption('composer.json');
  await code.locator('.hljs-attr').first().waitFor();
  await page.getByRole('button', { name: '切换主题' }).click();
  await page.screenshot({ path: path.join(output, 'json-and-inline-diff-light.png') });
  report.checks.push('浅色界面保持独立代码主题与清晰行内标记');
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  await browser?.close(); await new Promise(resolve => server ? server.close(resolve) : resolve());
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
console.log('PASS ' + report.checks.length + ' syntax and inline diff browser checks');
