import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'runtime-completion-20261211', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '生产检查点历史、恢复映射组件与隔离浏览器；合成存储，无真实Provider或外部操作', checks: [], errors: [], externalRequests: [], screenshots: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    appType: 'custom', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/runtime-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/runtime-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/runtime-completion.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.externalRequests.push(route.request().url()); return route.abort(); });
  await page.goto(origin + '/runtime-preview');
  const history = page.getByRole('button', { name: '恢复任务检查点', exact: true });
  const dialog = page.getByRole('dialog', { name: '任务检查点历史', exact: true });
  await check('历史按倒序展示，选择填入准确恢复指令并关闭弹窗', async () => {
    await history.click();
    const choices = dialog.locator('li button');
    await choices.first().waitFor(); assert.equal(await choices.count(), 3);
    assert.match(await choices.first().textContent(), /#3/);
    await choices.nth(1).click(); await dialog.waitFor({ state: 'hidden' });
    assert.match(await page.getByLabel('恢复草稿').textContent(), /^\/resume checkpoint:[a-f0-9]{64}$/);
  });
  await check('父级拒绝覆盖草稿时保持弹窗，读取错误可见并可重试', async () => {
    await page.getByRole('button', { name: '切换草稿保护' }).click();
    const original = await page.getByLabel('恢复草稿').textContent();
    await history.click(); await dialog.locator('li button').first().click();
    assert.equal(await dialog.count(), 1); assert.equal(await page.getByLabel('恢复草稿').textContent(), original);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '切换读取失败' }).click();
    await history.click(); await dialog.getByRole('alert').waitFor();
    assert.match(await dialog.getByRole('alert').textContent(), /合成读取失败/);
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: '切换读取失败' }).click();
    await history.click(); await dialog.locator('li button').first().waitFor(); await page.keyboard.press('Escape');
  });
  await check('切换会话后丢弃在途旧结果，不打开新会话弹窗', async () => {
    await page.getByRole('button', { name: '延迟读取' }).click(); await history.click();
    await dialog.getByRole('status').waitFor(); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '切换会话' }).click(); await page.getByRole('button', { name: '释放读取' }).click();
    assert.equal(await dialog.count(), 0);
    await history.click(); await dialog.locator('li button').first().waitFor(); await page.keyboard.press('Escape');
  });
  const settings = page.getByRole('region', { name: '合成MCP恢复配置' });
  const save = settings.getByRole('button', { name: '确认并保存核对适配器' });
  const text = settings.getByLabel('外部操作恢复适配器', { exact: true });
  await check('恢复映射仅接受有效配置，不把写工具加入只读合同', async () => {
    await settings.locator('summary').click(); await text.fill('not-json'); await save.click(); await settings.getByRole('alert').waitFor();
    await text.fill(JSON.stringify([{ id: 'bad', writeTool: 'deployment_status', statusTool: 'deploy' }])); await save.click();
    assert.match(await settings.getByRole('alert').textContent(), /可信只读名单/);
    await text.fill(JSON.stringify([{ id: 'publish', writeTool: 'deploy', statusTool: 'deployment_status' }])); await save.click();
    assert.match(await settings.locator('p[role=status]').textContent(), /已保存并绑定当前连接/);
  });
  await check('更改连接使信任失效，重新确认只读与映射才启用；支持清空', async () => {
    await settings.getByRole('button', { name: '更改连接' }).click();
    assert.match(await settings.textContent(), /连接配置已变化/); await save.click(); await settings.getByRole('alert').waitFor();
    await settings.getByRole('button', { name: '重新信任只读工具' }).click(); await save.click(); await settings.locator('p[role=status]').waitFor();
    await text.fill('[]'); await save.click(); assert.equal(await settings.getByLabel('已保存恢复映射').textContent(), '[]');
  });
  await check('深浅主题桌面尺寸可操作，无外部访问或页面错误', async () => {
    for (const [theme, width] of [['dark', 1440], ['light', 1024]]) {
      await page.setViewportSize({ width, height: 960 }); await page.locator('#app').evaluate((element, value) => { element.dataset.theme = value; }, theme);
      await history.click(); await dialog.locator('li button').first().waitFor();
      const bounds = await dialog.boundingBox(); assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 960);
      const file = theme + '.png'; await page.screenshot({ path: path.join(output, file), fullPage: true }); report.screenshots.push(file);
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []);
  });
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png'), fullPage: true }); throw error; }
finally { await browser?.close(); await server?.close(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); process.stdout.write(JSON.stringify({ output, ...report }, null, 2) + '\n'); }
