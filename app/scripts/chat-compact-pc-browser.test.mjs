import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(process.env.CODEGHOST_PC_COMPACT_EVIDENCE || '../.dgb-local/composer-restore-20261206/pc-compact');
await mkdir(out, { recursive: true });
const entry = path.join(app, '.dgb-local/chat-compact/pc.html');
await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/workbench-layers-pc.browser.tsx"></script>');
const bundle = await build({ root: app, configFile: false, envDir: false, publicDir: false, plugins: [react(), tailwindcss()],
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, target: 'es2022', sourcemap: true, rollupOptions: { input: entry } } });
for (const item of bundle.output.filter(item => item.fileName.endsWith('.map'))) await writeFile(path.join(out, path.basename(item.fileName)), item.source);
const files = new Map(bundle.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
files.set('icon-codeghost.svg', await readFile(path.join(app, 'public/icon-codeghost.svg')));
const server = createServer((request, response) => {
  const key = request.url === '/' ? [...files.keys()].find(key => key.endsWith('.html')) : request.url.slice(1);
  response.setHeader('Content-Type', key.endsWith('.js') ? 'application/javascript' : key.endsWith('.css') ? 'text/css' : key.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8');
  response.end(files.get(key) || '');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { status: 'running', checks: [], errors: [], external: [], layouts: [], scope: '真实PC React/Chrome与共享输入控件，IPC和历史为隔离合成数据' };
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
await context.route('**/*', route => {
  if (new URL(route.request().url()).origin === origin) return route.continue();
  report.external.push(route.request().url()); return route.abort();
});
await context.addInitScript({ content: '(' + interactionBackendFixture.toString() + ')();' });
const page = await context.newPage(); page.setDefaultTimeout(10000);
page.on('pageerror', error => report.errors.push(error.message));
await page.coverage.startJSCoverage({ resetOnNavigation: false });
try {
  await page.goto(origin); const input = page.locator('#chatInput'); await input.waitFor();
  await page.evaluate(() => window.__workbenchPC.set({ model: 'deepseek-v4.1-flash', thinking: true, power: '高' }));
  await page.locator('.cg-model-trigger').waitFor();
  assert.equal(await page.getByRole('button', { name: '思考强度', exact: true }).count(), 0);
  assert.equal(await page.locator('.cg-composer-context').count(), 0);
  for (const width of [1024, 1200, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const layout = await page.locator('.cg-composer-toolbar').evaluate(bar => {
      const bounds = bar.getBoundingClientRect();
      return { left: bounds.left, right: bounds.right, controls: [...bar.querySelectorAll('button')].filter(button => button.offsetWidth).map(button => {
        const r = button.getBoundingClientRect(); return { label: button.getAttribute('aria-label'), x: r.x, right: r.right, height: r.height };
      }) };
    });
    assert.ok(layout.controls.length >= 8, JSON.stringify(layout));
    for (const [index, control] of layout.controls.entries()) {
      assert.ok(control.height <= 30 && control.x >= layout.left - 1 && control.right <= layout.right + 1, JSON.stringify(layout));
      if (index) assert.ok(control.x >= layout.controls[index - 1].right, JSON.stringify(layout));
    }
    assert.ok(Math.abs(layout.controls.at(-1).right - layout.right) < 1);
    assert.equal(layout.controls[0].label, '选择本次会话的项目文件夹');
    assert.deepEqual(layout.controls.slice(-2).map(item => item.label), ['上下文用量', '发送任务']);
    const modelIndex = layout.controls.findIndex(item => item.label?.startsWith('模型：'));
    assert.match(layout.controls[modelIndex - 1].label, /^执行方式/);
    assert.equal(layout.controls[modelIndex + 1].label, '增强提示词'); report.layouts.push({ width, ...layout });
  }
  await page.locator('.cg-model-trigger').click();
  await page.getByRole('group', { name: '当前模型思考设置' }).getByRole('button', { name: '最高思考', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__workbenchPC.snapshot().power), '最高');
  await page.keyboard.press('Escape');
  assert.match(await page.locator('.cg-model-trigger').innerText(), /最高/);
  await input.fill('整理历史加载问题');
  await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.getByRole('button', { name: '采用增强', exact: true }).click();
  assert.match(await input.inputValue(), /整理历史加载问题/);
  await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.getByRole('button', { name: '撤销增强', exact: true }).click();
  assert.equal(await input.inputValue(), '整理历史加载问题');
  await page.locator('.cg-execution-trigger').click();
  await page.getByRole('menuitemradio').filter({ has: page.locator('strong', { hasText: '放手去做' }) }).click();
  assert.equal(await page.evaluate(() => window.__workbenchPC.snapshot().exec), 'fullauto');
  await page.screenshot({ path: path.join(out, 'pc-chat.png') });
  report.checks.push('PC与插件恢复单行底栏，思考仅在模型菜单，上下文与30px发送相邻');
  report.checks.push('PC思考修改、增强采用/撤销与自主模式实际状态更新，草稿保留');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.failure = String(error); report.status = 'failed'; process.exitCode = 1;
  await page.screenshot({ path: path.join(out, 'failure.png') });
} finally {
  await writeFile(path.join(out, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
