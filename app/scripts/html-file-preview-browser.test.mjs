import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(app, process.env.CODEGHOST_HTML_PREVIEW_EVIDENCE || '../.dgb-local/html-preview-20261207/browser');
await mkdir(out, { recursive: true });
const entry = path.resolve(app, process.env.CODEGHOST_HTML_PREVIEW_ENTRY || '.dgb-local/html-preview-20261207/index.html');
await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/html-file-preview.browser.tsx"></script>');
const result = await build({ root: app, envDir: false, publicDir: false, configFile: false, plugins: [react(), tailwindcss()],
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, sourcemap: true, rollupOptions: { input: entry } } });
const files = new Map(result.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
for (const [name, content] of files) if (name.endsWith('.map')) await writeFile(path.join(out, path.basename(name)), content);
const html = [...files.keys()].find(name => name.endsWith('.html'));
const desktopPolicy = JSON.parse(await readFile(path.join(app, 'src-tauri/tauri.conf.json'), 'utf8')).app.security.csp;
const pluginBuilder = await readFile(path.join(app, '../plugins/jetbrains/scripts/build-webview.mjs'), 'utf8');
const pluginPolicy = /const policy = "([^"]+)"/.exec(pluginBuilder)[1];
const server = createServer((request, response) => {
  const name = request.url === '/' ? html : request.url.slice(1);
  response.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html;charset=utf-8'); response.end(files.get(name) || '');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { checks: [], errors: [], external: [], scope: '真实Chrome与共享React组件、合成文件，不代表用户业务HTML或Office程序验收' };
let browser, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (report.external.push(route.request().url()), route.abort()));
  page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false }); await page.goto(origin);
  await check('主区完整渲染935KiB级HTML、相对CSS与位图；脚本和外网被隔离', async () => {
    const frame = page.frameLocator('iframe[title="HTML网页预览"]');
    await frame.getByRole('heading', { name: '主区网页预览' }).waitFor();
    assert.equal(await frame.locator('footer').innerText(), '完整页尾');
    assert.equal(await frame.locator('h1').evaluate(node => getComputedStyle(node).color), 'rgb(19, 120, 54)');
    assert.equal(await frame.locator('img').evaluate(node => node.complete && node.naturalWidth === 1), true);
    assert.equal(await frame.locator('a').getAttribute('href'), null);
    assert.equal(await page.evaluate(() => window.__unsafeExecuted), undefined);
    assert((await page.locator('iframe').boundingBox()).height > 720);
    assert.equal(await page.locator('iframe').getAttribute('sandbox'), ''); assert.deepEqual(report.external, []);
    await page.screenshot({ path: path.join(out, 'main-html-preview.png') });
  });
  await check('交互预览仅显式启动，脚本不进入主窗口，停止与切换均关闭独立页面', async () => {
    await page.getByRole('button', { name: '动态页' }).click();
    const run = page.getByRole('button', { name: '运行预览' });
    await run.waitFor();
    assert.equal(await page.evaluate(() => window.__htmlFixture.scriptReads), 0);
    assert.equal(await page.frameLocator('iframe').locator('script').count(), 0);
    await run.click();
    await page.waitForFunction(() => window.__htmlFixture.runtime.some(r => r.action === 'layout'));
    const start = await page.evaluate(() => window.__htmlFixture.runtime[0]);
    assert.equal(start.action, 'start');
    assert(start.bounds.height > 720);
    assert(!start.html.includes('src="render.js"'));
    assert.equal(await page.locator('iframe').count(), 0);
    // Independently check the prepared script and defer order in a fresh
    // browser context. Native WebView2 command responses above are fixtures.
    const separate = await browser.newPage();
    await separate.setContent(start.html);
    assert.equal(await separate.locator('canvas').evaluate(c => c.getContext('2d').getImageData(5, 5, 1, 1).data[3]), 255);
    await separate.close();
    await page.getByRole('button', { name: '停止预览' }).click();
    await page.locator('iframe').waitFor();
    assert.deepEqual(await page.evaluate(() => window.__htmlFixture.runtime.at(-1)), { action: 'close', owner: start.owner });
    await run.click();
    await page.waitForFunction(() => window.__htmlFixture.runtime.filter(r => r.action === 'start').length === 2);
    await page.getByRole('button', { name: '网页', exact: true }).click();
    await page.waitForFunction(() => window.__htmlFixture.runtime.filter(r => r.action === 'close').length === 2);
    assert.notEqual(await page.evaluate(() => window.__htmlFixture.runtime.at(-1).owner), start.owner);
  });
  await check('交互预览拒绝授权外脚本及伪装后缀', async () => {
    assert.deepEqual(await page.evaluate(async () => {
      const paths = [], errors = [];
      for (const src of ['https://outside.invalid/x.js', '../x.js', 'x.js.txt', 'file:///x.js']) {
        try {
          await window.__htmlFixture.prepareInteractiveDocument('<script src="' + src + '"></script>', {
            path: 'index.html', loadText: path => { paths.push(path); throw Error('outside'); },
          });
        } catch { errors.push(src); }
      }
      return { paths, rejected: errors.length };
    }), { paths: [], rejected: 4 });
  });
  await check('预览/源码切换、刷新和本机浏览器入口', async () => {
    await page.getByRole('button', { name: '源码', exact: true }).click(); await page.getByRole('region', { name: '文件内容（本页行号）' }).waitFor();
    assert.equal(await page.locator('iframe').count(), 0);
    await page.getByRole('button', { name: '预览', exact: true }).click(); await page.locator('iframe').waitFor();
    const reads = await page.evaluate(() => window.__htmlFixture.reads);
    await page.getByRole('button', { name: '刷新文档预览' }).click(); await page.locator('iframe').waitFor();
    assert((await page.evaluate(() => window.__htmlFixture.reads)) > reads);
    assert.equal(await page.evaluate(() => window.__htmlFixture.opens), 0);
    await page.getByRole('button', { name: '本机浏览器', exact: true }).click(); assert.equal(await page.evaluate(() => window.__htmlFixture.opens), 1);
  });
  await check('读取失败可刷新恢复，离开后忽略迟到结果', async () => {
    await page.evaluate(() => { window.__htmlFixture.fail = true; }); await page.getByRole('button', { name: '刷新文档预览' }).click();
    await page.getByRole('alert').filter({ hasText: '文件暂时不可读' }).waitFor();
    await page.evaluate(() => { window.__htmlFixture.fail = false; window.__htmlFixture.hold = true; });
    await page.getByRole('button', { name: '刷新文档预览' }).click();
    await page.getByRole('button', { name: 'Office', exact: true }).click();
    await page.evaluate(() => { window.__htmlFixture.hold = false; window.__htmlFixture.release(); });
    assert.equal(await page.locator('iframe').count(), 0);
  });
  await check('Office只显式打开本机程序，缺少程序时明确反馈', async () => {
    const reads = await page.evaluate(() => window.__htmlFixture.reads);
    await page.getByRole('button', { name: '用本机默认应用打开' }).click();
    assert.equal(await page.evaluate(() => window.__htmlFixture.office), 1);
    assert.equal(await page.evaluate(() => window.__htmlFixture.reads), reads);
    await page.evaluate(() => { window.__htmlFixture.fail = true; }); await page.getByRole('button', { name: '用本机默认应用打开' }).click();
    await page.getByRole('alert').filter({ hasText: '未安装关联程序' }).waitFor();
    await page.screenshot({ path: path.join(out, 'office-local-open.png') });
  });
  await check('恶意地址与资源失败不阻断正文，也不读取授权外资源', async () => {
    const result = await page.evaluate(async () => {
      const f = window.__htmlFixture; const paths = [];
      const value = await f.prepareHtmlPreview('<link rel="stylesheet" href="../../.env"><img src="https://x.invalid/a.png"><img src="../.env"><img src="a.png"><a href="file:///C:/secret">跳转</a>',
        { path: 'a.html', loadText: async path => { paths.push(path); throw Error('no'); }, loadImage: async path => { paths.push(path); return 'invalid'; } });
      return { ...value, paths };
    });
    assert.deepEqual(result.paths, ['a.png']); assert(result.notices.length >= 1); assert(!result.html.includes('href="file:'));
    await page.evaluate(() => { window.__htmlFixture.fail = false; window.__htmlFixture.failAssets = true; });
    await page.getByRole('button', { name: '网页', exact: true }).click(); await page.locator('iframe').waitFor();
    await page.getByText('部分图片未载入，可用本机浏览器查看', { exact: true }).waitFor();
  });
  await check('实际文件树按目录授权加载HTML、样式及图片，浏览器按钮仅显式触发', async () => {
    await page.getByRole('button', { name: '文件树', exact: true }).click();
    await page.getByRole('button', { name: '选择目录', exact: true }).click();
    await page.getByText('index.html', { exact: true }).click(); await page.locator('iframe').waitFor();
    await page.frameLocator('iframe').getByRole('heading', { name: '主区网页预览' }).waitFor();
    await page.getByRole('button', { name: '本机浏览器', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__htmlFixture.nativeOpens), 1);
  });
  await check('资源数量与总量限制、缺少读取器、页内锚点和取消边界', async () => {
    const results = await page.evaluate(async () => {
      const f = window.__htmlFixture;
      const noAssets = await f.prepareHtmlPreview('<link rel="icon" href="x"><img src="a.png"><img src="' + f.image + '"><a href="#here">页内</a>', { path: 'a.html' });
      let calls = 0;
      const many = await f.prepareHtmlPreview('<img src="a.png">'.repeat(26), { path: 'a.html', loadImage: async () => { calls++; return f.image; } });
      const css = 'a'.repeat(2 * 1024 * 1024);
      const large = await f.prepareHtmlPreview('<link rel="stylesheet" href="a.css"><img src="a.png">', { path: 'a.html',
        loadText: async (_, request) => { const end = Math.min(request.offset + 32768, css.length); return { offset: request.offset, text: css.slice(request.offset, end), next: end === css.length ? null : end, totalBytes: css.length, revision: 'a'.repeat(64) }; }, loadImage: async () => f.image });
      const wrongExtension = await f.prepareHtmlPreview('<link rel="stylesheet" href="secret.txt">', { path: 'a.html', loadText: async () => { throw Error('不应调用'); } });
      const stop = new AbortController(); stop.abort(); let aborted = false;
      try { await f.prepareHtmlPreview('<p>x</p>', { path: 'a.html', signal: stop.signal }); } catch { aborted = true; }
      return { anchor: noAssets.html.includes('href="#here"'), noAssets: noAssets.notices.length, calls,
        many: many.notices.length, large: large.notices.length, wrong: wrongExtension.notices.length, aborted };
    });
    assert.equal(results.anchor, true); assert.equal(results.calls, 24); assert.equal(results.aborted, true);
    for (const name of ['noAssets', 'many', 'large', 'wrong']) assert(results[name] > 0);
  });
  await check('PC和插件真实宿主CSP均允许隔离srcdoc，预览脚本仍不能执行', async () => {
    for (const policy of [desktopPolicy, pluginPolicy]) {
      const target = await browser.newPage({ viewport: { width: 900, height: 700 } });
      // 外层只替换夹具脚本加载方式；frame/img/connect及子文档策略原样验证。
      await target.route(origin + '/**', async route => {
        const response = await route.fetch(); const headers = { ...response.headers(), 'content-security-policy': policy.replace(/script-src [^;]+/, "script-src 'self'") };
        await route.fulfill({ response, headers });
      });
      await target.goto(origin); await target.frameLocator('iframe').getByRole('heading', { name: '主区网页预览' }).waitFor();
      assert.equal(await target.evaluate(() => window.__unsafeExecuted), undefined); await target.close();
    }
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'implemented';
} catch (error) { report.status = 'partial'; report.failure = error.stack; process.exitCode = 1; }
finally {
  if (page) await writeFile(path.join(out, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await browser?.close(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
