import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const app = path.resolve(import.meta.dirname, '..'), root = path.resolve(app, '..');
const output = path.join(root, process.env.CODEGHOST_SHELL_BROWSER_EVIDENCE || '.dgb-local/container-shell-20261212/browser-1');
assert.ok(output.startsWith(path.join(root, '.dgb-local') + path.sep));
try { assert.equal((await readdir(output)).length, 0, '保留旧证据'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.CODEGHOST_BROWSER_MODULE || path.join(root, '.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report = { status: 'partial', scope: '生产Shell设置；合成原生IPC，无真实容器、模型或密钥', checks: [], errors: [], externalRequests: [] };
const check = async (name, fn) => { await fn(); report.checks.push(name); console.log('PASS ' + name); };
let browser, server, page;
try {
  await build({ root: app, configFile: false, envDir: false, publicDir: false, logLevel: 'warn', plugins: [tailwindcss(), react()], define: { 'process.env.NODE_ENV': '"production"' },
    build: { outDir: path.join(output, 'web'), lib: { entry: path.join(app, 'src/__tests__/shell-backend.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' }, minify: false } });
  server = createServer(async (req, res) => { try {
    const name = new URL(req.url, 'http://localhost').pathname;
    if (name === '/') { res.setHeader('Content-Type', 'text/html;charset=utf-8'); res.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
    assert.match(name, /^\/[a-zA-Z0-9._-]+$/); res.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); res.end(await readFile(path.join(output, 'web', name.slice(1))));
  } catch { res.writeHead(404).end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.externalRequests.push(route.request().url()); return route.abort(); });
  page.on('pageerror', error => report.errors.push(String(error))); page.on('dialog', dialog => dialog.accept());
  await page.goto(origin); await page.getByRole('button', { name: /Shell执行环境/ }).click();
  await page.getByRole('button', { name: /配置本地容器/ }).click();
  await check('默认仅读取配置；未确认信任不可探测或启用容器', async () => {
    assert.equal(await page.getByRole('button', { name: '检查本机引擎与镜像' }).isDisabled(), true);
    const calls = await page.evaluate(() => window.__shellFixture.calls()); assert.ok(calls.length > 0); assert.ok(calls.every(row => row.command === 'shell_backend_status'));
    await page.getByLabel('容器引擎绝对路径').fill('C:\\fixture\\docker.exe');
    await page.getByLabel('容器镜像ID').fill('sha256:' + 'a'.repeat(64)); await page.getByRole('checkbox').check();
  });
  await check('检查与启用分离；修改配置使旧候选失效', async () => {
    await page.getByRole('button', { name: '检查本机引擎与镜像' }).click(); await page.getByRole('button', { name: '确认并启用本地容器' }).waitFor();
    assert.equal((await page.evaluate(() => window.__shellFixture.calls())).filter(row => row.command === 'shell_backend_save').length, 0);
    await page.getByLabel('容器命令UID').fill('1000'); assert.equal(await page.getByRole('button', { name: '确认并启用本地容器' }).count(), 0);
    await page.getByRole('button', { name: '检查本机引擎与镜像' }).click(); await page.getByRole('button', { name: '确认并启用本地容器' }).click();
    await page.getByText('已启用本地容器Shell；后续命令使用已确认的固定限制。').waitFor();
    assert.equal((await page.evaluate(() => window.__shellFixture.state())).config.uid, 1000);
    await page.setViewportSize({ width: 1280, height: 900 }); await page.locator('#app').evaluate(element => { element.style.zoom = '1.25'; });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.screenshot({ path: path.join(output, 'container-enabled-125.png'), fullPage: true });
  });
  await check('重启待核对记录阻止降级；明确停止后恢复选择', async () => {
    await page.evaluate(() => window.__shellFixture.pending()); await page.getByRole('button', { name: /Shell执行环境/ }).click();
    assert.equal(await page.getByRole('button', { name: '使用本机Shell' }).isDisabled(), true);
    await page.getByRole('button', { name: '核对本机状态' }).click();
    assert.equal(await page.getByRole('button', { name: '使用本机Shell' }).isDisabled(), true);
    await page.getByRole('button', { name: '停止已记录容器' }).click();
    await page.getByRole('button', { name: '使用本机Shell' }).click();
    await page.getByText('已切换为本机Shell。').waitFor();
    assert.equal((await page.evaluate(() => window.__shellFixture.state())).config.backend, 'local');
    await page.screenshot({ path: path.join(output, 'local-restored.png') });
  });
  await check('启动冲突禁止误停，按名称和完整身份核对后保留结果未知', async () => {
    await page.evaluate(() => window.__shellFixture.pending(true));
    await page.getByRole('button', { name: /Shell执行环境/ }).click();
    await page.getByText(/启动记录冲突/).waitFor();
    assert.equal(await page.getByRole('button', { name: '停止已记录容器' }).isDisabled(), true);
    await page.getByRole('button', { name: '核对并解除占用' }).click();
    await page.getByText('已解除占用。原任务结果仍为未知。').waitFor();
    const calls = await page.evaluate(() => window.__shellFixture.calls());
    assert.deepEqual(calls.filter(item => item.command === 'shell_backend_release_conflict').map(item => item.args),
      [{ name: 'codeghost-' + 'a'.repeat(32), id: 'c'.repeat(64) }]);
    assert.equal((await page.evaluate(() => window.__shellFixture.state())).runs[0].state, 'unknown');
  });
  await check('文件树键盘菜单只选中目标，不打开文件或发起宿主请求', async () => {
    await page.evaluate(() => window.__shellFixture.fileMenu());
    const button = page.getByRole('button', { name: 'main.ts', exact: true });
    await button.focus();
    const offset = await page.evaluate(() => window.__shellFixture.calls().length);
    await button.press('F10');
    assert.equal(await page.evaluate(() => window.__shellFixture.calls().length), offset);
    await button.press('Shift+F10');
    assert.equal(await page.evaluate(() => window.__shellFixture.calls().length), offset + 1);
    await button.press('ContextMenu');
    assert.deepEqual(await page.evaluate(n => window.__shellFixture.calls().slice(n), offset),
      Array.from({ length: 2 }, () => ({ command: 'fixture-menu', args: { path: 'main.ts' } })));
  });
  let rejected = 0;
  for (const [kind, expected, theme, width, zoom] of [
    ['container', /禁止直接联网.*不回退本机.*128 个进程.*512 MiB/s, 'dark', 1280, 1.25],
    ['node', /Node 兼容模式.*不限制出站.*40 秒/s, 'light', 390, 1],
    ['legacy', /均未核实/, 'dark', 390, 1],
    ['process', /托管进程.*不限制出站.*可持续运行/s, 'light', 1280, 1.25],
  ]) {
    await check('命令审批 ' + kind + ' ' + theme + ' ' + width, async () => {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(({ kind, theme, zoom }) => {
        const app = document.getElementById('app');
        app.style.zoom = String(zoom);
        app.dataset.theme = theme;
        window.__shellFixture.preview(kind);
      }, { kind, theme, zoom });
      const modal = page.getByRole('dialog');
      await modal.waitFor();
      const content = await modal.innerText();
      assert.match(content, expected);
      assert.doesNotMatch(content, /AppContainer|e{64}/);
      assert.equal(await modal.locator('.approval-boundary').count(), 1);
      assert.equal(await modal.locator('.execution-environment').count(), 0);
      assert.equal(await modal.evaluate(el => [el, el.querySelector('.modal-body')].every(node =>
        node.scrollWidth <= node.clientWidth + 1) && el.getBoundingClientRect().bottom <= innerHeight + 1
        && el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= -1), true);
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-dialog-initial'));
      assert.equal(await modal.getByRole('button', { name: '拒绝这一步', exact: true }).evaluate(el =>
        el === document.activeElement && el.getBoundingClientRect().bottom <= innerHeight), true);
      const contrast = await modal.locator('.btn-secondary').evaluate(el => {
        const style = getComputedStyle(el);
        function luminance(rgb) {
          const [r, g, b] = rgb.match(/[\d.]+/g).map(value => {
            const c = Number(value) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const a = luminance(style.color), b = luminance(style.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      assert.ok(contrast >= 4.5, '拒绝按钮对比度 ' + contrast);
      assert.match(content, /可能不可撤销/);
      assert.match(content, /node --test tests\/unit.mjs/);
      assert.doesNotMatch(content, /全部放行|陪我一会儿/);
      const policy = modal.locator('.approval-policy');
      assert.equal(await policy.locator('p').isVisible(), false);
      await page.screenshot({ path: path.join(output, 'approval-' + kind + '.png'), animations: 'disabled' });
      await policy.locator('summary').press('Enter');
      assert.equal(await policy.locator('p').isVisible(), true);
      assert.deepEqual(await page.evaluate(() => window.__shellFixture.decisions()), [0, rejected]);
      const tooltipOpen = await page.getByRole('tooltip').count() > 0;
      await page.keyboard.press('Escape');
      if (tooltipOpen) await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'hidden', timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.__shellFixture.decisions()), [0, ++rejected]);
    });
  }
  assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []); report.status = 'passed';
} catch (error) { report.error = String(error.stack ?? error); process.exitCode = 1; console.error(report.error); }
finally { if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); server?.close(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); }
