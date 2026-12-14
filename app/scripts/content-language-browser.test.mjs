import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { verifyGitConfigPreview } from './git-config-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(environment.repositoryRoot, process.env.CODEGHOST_LANGUAGE_EVIDENCE || '.dgb-local/content-language-20261211/browser');
if (!output.startsWith(path.join(environment.repositoryRoot, '.dgb-local') + path.sep)) throw new Error('证据目录必须位于本仓.dgb-local内');
try { if ((await readdir(output)).length) throw new Error('证据目录非空，请指定新目录保留上一轮结果'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(output, { recursive: true });
const report = { status: 'partial', scope: '生产Shell、文件树与预览；合成IPC和剪贴板，无用户文件或Provider调用', checks: [], errors: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  await build({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warn', plugins: [tailwindcss(), react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    build: { outDir: path.join(output, 'web'), lib: { entry: path.join(environment.appRoot, 'src/__tests__/file-preview-dock.browser.tsx'),
      formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' }, minify: false } });
  server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://localhost').pathname;
      if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(
        '<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
      if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript');
      response.end(await readFile(path.join(output, 'web', name.slice(1))));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  await page.addInitScript({ content: '(' + interactionBackendFixture.toString() + ')();' });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/?fixture=workbench', { waitUntil: 'commit', timeout: 60000 });
  await page.locator('#chatInput').waitFor({ timeout: 60000 });
  await page.evaluate(() => {
    window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: true, reviewCollapsed: false } });
    window.__previewDockFixture.sniffFiles = {
      '.version': ['version=synthetic\nport=3306\n'], '.example.env': ['# synthetic only\nAPP=sample\nPORT=3306\n'],
      '.constant': ['{"name":"synthetic","count":42}'], '.unknown-format': ['name: synthetic\ncount: 42\n'],
      '.php-entry': ['<?php echo "synthetic";'], '.launcher': ['#!/usr/bin/env bash\nNAME=synthetic\n'],
      'empty-unknown': [''], 'filled-unknown': ['ordinary synthetic text'],
      '.paged-config': ['version=first\n', '<?php echo "second page";'], '.late-config': ['port=8080\n'],
    };
  });
  const tree = page.locator('.workspace-file-tree');
  await tree.waitFor();
  await tree.getByRole('button', { name: /刷新/ }).click();
  const preview = page.getByRole('region', { name: '文件预览', exact: true });
  const code = () => preview.locator('.cg-local-preview-page:not([hidden]) .cg-code-source code');
  const selector = () => preview.getByLabel('代码语言', { exact: true });
  const reads = () => page.evaluate(() => window.__previewDockFixture.browserRequests.filter(request => request.action === 'readPage').length);
  const open = async name => { await tree.getByRole('button', { name, exact: true }).click(); await code().waitFor(); };
  await check('无后缀配置与env、JSON、PHP和Shebang自动着色，首段读取不增加', async () => {
    for (const [name, language] of [['.version', 'properties'], ['.example.env', 'dotenv'], ['.constant', 'json'], ['.php-entry', 'php'], ['.launcher', 'bash']]) {
      const before = await reads(); await open(name);
      await code().locator('[class]').first().waitFor();
      assert.equal(await code().getAttribute('data-language'), language, name);
      assert.equal(await selector().inputValue(), 'auto'); assert.equal(await selector().count(), 1);
      assert.equal(await reads(), before + 1);
    }
  });
  await check('语言控件在复制按钮旁；手动覆盖无需读取，纯文本保真且不进入高亮器', async () => {
    await open('.unknown-format'); const before = await reads();
    assert.equal(await selector().evaluate(element => element.parentElement.className), 'cg-file-language-host');
    for (const language of ['json', 'yaml', 'properties']) {
      await selector().selectOption(language);
      await page.waitForFunction(value => document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-source code')?.dataset.language === value, language);
    }
    await selector().selectOption('plaintext');
    await page.waitForFunction(() => !document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-source code span'));
    assert.equal(await code().textContent(), 'name: synthetic\ncount: 42\n');
    assert.equal(await reads(), before);
    await preview.getByRole('button', { name: '复制代码', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.copied), 'name: synthetic\ncount: 42\n');
  });
  await check('语言选择按标签保存，隐藏标签不向工具栏注入重复选择器', async () => {
    await preview.getByRole('tab', { name: '.version', exact: true }).click();
    assert.equal(await selector().inputValue(), 'auto');
    await selector().selectOption('yaml');
    await preview.getByRole('tab', { name: '.unknown-format', exact: true }).click();
    assert.equal(await selector().inputValue(), 'plaintext');
    await preview.getByRole('tab', { name: '.version', exact: true }).click();
    assert.equal(await selector().inputValue(), 'yaml'); assert.equal(await page.getByLabel('代码语言', { exact: true }).count(), 1);
  });
  await check('分页只依据文件首段；纯文本覆盖跨翻页与刷新保留，自动模式可以恢复', async () => {
    await open('.paged-config'); await code().locator('.hljs-attr').waitFor();
    await preview.getByRole('button', { name: '下一页文件', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-source')?.textContent.includes('second page'));
    assert.match(await selector().locator('option:checked').textContent(), /Properties/);
    assert.equal(await code().getAttribute('data-language'), 'properties');
    await selector().selectOption('plaintext');
    await preview.getByRole('button', { name: '上一页文件', exact: true }).click(); await code().waitFor();
    assert.equal(await selector().inputValue(), 'plaintext');
    await preview.getByRole('button', { name: '重新读取文件', exact: true }).click(); await code().waitFor();
    assert.equal(await selector().inputValue(), 'plaintext');
    await selector().selectOption('auto'); await code().locator('.hljs-attr').first().waitFor();
  });
  await check('延迟读取不会覆盖用户手动选择，空文件透明图标不影响名称和选择', async () => {
    await page.evaluate(() => { window.__previewDockFixture.hold = '.late-config'; });
    await tree.getByRole('button', { name: '.late-config', exact: true }).click();
    await selector().selectOption('yaml');
    await page.waitForFunction(() => window.__previewDockFixture.reads.includes('.late-config'));
    await page.evaluate(() => { window.__previewDockFixture.hold = ''; window.__previewDockFixture.release(); });
    await code().waitFor(); assert.equal(await selector().inputValue(), 'yaml');
    assert.equal(await code().getAttribute('data-language'), 'yaml');
    assert.equal(await tree.getByRole('button', { name: 'empty-unknown', exact: true }).locator('.review-file-icon').evaluate(element => getComputedStyle(element).opacity), '0');
    assert.equal(await tree.getByRole('button', { name: 'filled-unknown', exact: true }).locator('.review-file-icon').evaluate(element => getComputedStyle(element).opacity), '1');
    await open('empty-unknown'); assert.equal(await selector().inputValue(), 'auto');
    assert.equal(await preview.getByRole('button', { name: '下一页文件', exact: true }).isDisabled(), true);
  });
  await check('桌面窗口与125%缩放下语言选择器和复制按钮可见且不越界', async () => {
    await preview.getByRole('tab', { name: '.version', exact: true }).click();
    await selector().selectOption('auto'); await code().locator('.hljs-attr').first().waitFor();
    const keyColor = await code().locator('.hljs-attr').first().evaluate(element => getComputedStyle(element).color);
    const valueColor = await code().locator('.hljs-string').first().evaluate(element => getComputedStyle(element).color);
    assert.notEqual(keyColor, valueColor, '键和值具有不同实际颜色');
    for (const [width, height, zoom] of [[1440, 960, 1], [1024, 768, 1], [1440, 960, 1.25]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
      await selector().waitFor();
      const bounds = await preview.boundingBox();
      for (const control of [selector(), preview.getByRole('button', { name: '复制代码', exact: true })]) {
        const box = await control.boundingBox(); assert.ok(box.width >= 24 && box.height >= 20);
        assert.ok(box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width + 1);
      }
      await page.screenshot({ path: path.join(output, 'language-' + width + '-' + zoom + '.png') });
    }
  });
  await verifyGitConfigPreview({ page, tree, preview, code, selector, reads, open, check, output });
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.error = String(error.stack ?? error); console.error(report.error); process.exitCode = 1; }
finally {
  if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
