import assert from 'node:assert/strict';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = resolve(process.env.CODEGHOST_UI_OUTPUT ?? '../.dgb-local/ui-redesign-20261115/primitives');
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], external: [], scope: '真实共享UI，合成文件与会话，不使用个人数据或付费模型' };
const check = async (name, run) => { await run(); report.checks.push(name); console.log('PASS ' + name); };
let server, browser;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, plugins: [tailwindcss(), react()], appType: 'custom', resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**'] } } });
  server.middlewares.use('/primitives', async (_request, response, next) => { try { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/primitives', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="/src/__tests__/workbench-primitives.browser.tsx"></script></body></html>')); } catch (error) { next(error); } });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', permissions: ['clipboard-read', 'clipboard-write'] });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  const page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin + '/primitives'); await page.getByRole('combobox', { name: '自定义比较基准' }).waitFor();
  await check('药丸开关鼠标、Space、Enter、受控状态与禁用按钮', async () => {
    const control = page.getByRole('switch', { name: '测试开关', exact: true });
    assert.equal(await control.getAttribute('aria-checked'), 'false');
    await control.click(); assert.equal(await control.getAttribute('aria-checked'), 'true');
    await control.focus(); await page.keyboard.press('Space'); assert.equal(await control.getAttribute('aria-checked'), 'false');
    await page.keyboard.press('Enter'); assert.equal(await control.getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('[data-switch-changes]').getAttribute('data-switch-changes'), '3');
    assert.equal(await page.getByRole('switch', { name: '禁用开关' }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '禁用按钮' }).isDisabled(), true);
    await page.getByRole('button', { name: '重置开关' }).click();
    assert.equal(await control.getAttribute('aria-checked'), 'false');
  });
  await check('下拉框鼠标选择、空值、禁用项、Escape及焦点返回', async () => {
    const trigger = page.getByRole('combobox', { name: '自定义比较基准' });
    await trigger.click(); await page.getByRole('option', { name: 'Git 全部改动', exact: true }).click();
    assert.equal(await page.locator('output').textContent(), 'git');
    await trigger.focus(); await page.keyboard.press('Enter'); await page.getByRole('listbox').waitFor();
    await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent?.trim() === '选择任务');
    await page.keyboard.press('ArrowDown'); await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent?.trim() === '任务快照'); await page.keyboard.press('Enter');
    assert.equal(await page.locator('output').textContent(), 'task');
    await trigger.click(); assert.equal(await page.getByRole('option', { name: '不可用任务' }).getAttribute('data-disabled'), ''); await page.keyboard.press('Escape');
    assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
    assert.equal(await page.getByRole('combobox', { name: '禁用选项' }).isDisabled(), true);
    await trigger.click(); await page.getByRole('option', { name: '选择任务', exact: true }).click(); assert.equal(await page.locator('output').textContent(), '未选择');
  });
  await check('下拉弹层Escape不会关闭父设置窗口', async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    const select = page.getByRole('combobox', { name: '弹窗选项' }); await select.click(); await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name: '测试设置' }).isVisible(), true);
    await page.getByRole('listbox').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: '测试设置' }).waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('dialog', { name: '测试设置' }).count(), 0);
  });
  await check('代码显式语法高亮、复制原文和未知语言安全降级', async () => {
    await page.locator('.hljs-keyword').first().waitFor();
    assert.equal(await page.locator('.response-code-block pre script,.response-code-block pre svg').count(), 0);
    assert.match(await page.locator('.response-code-block').nth(1).textContent(), /svg onload/);
    await page.getByRole('button', { name: '复制代码', exact: true }).first().click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /const answer: number = 42/);
  });
  await check('Diff旧新行号与增删底色真实渲染', async () => {
    assert.deepEqual(await page.locator('.dl.del .diff-line-number').allTextContents(), ['11', '']);
    assert.deepEqual(await page.locator('.dl.add .diff-line-number').allTextContents(), ['', '11']);
    assert.notEqual(await page.locator('.dl.add').evaluate(element => getComputedStyle(element).backgroundColor), await page.locator('.dl.del').evaluate(element => getComputedStyle(element).backgroundColor));
  });
  await check('侧栏悬浮操作、原位重命名保存和取消', async () => {
    const row = page.locator('.session-managed-row'); await row.hover(); await page.getByRole('button', { name: '重命名会话：实现项目文件检索', exact: true }).click();
    await page.getByRole('textbox', { name: '会话名称', exact: true }).fill('新的项目标题'); await page.getByRole('button', { name: '保存会话名称', exact: true }).click(); assert.equal(await page.locator('.s-title').textContent(), '新的项目标题');
    await row.hover(); await page.getByRole('button', { name: '重命名会话：新的项目标题', exact: true }).click(); await page.getByRole('textbox', { name: '会话名称', exact: true }).fill('取消的标题'); await page.keyboard.press('Escape'); assert.equal(await page.locator('.s-title').textContent(), '新的项目标题');
  });
  for (const theme of ['dark', 'light', 'custom']) await check('主题可读与弹层继承：' + theme, async () => {
    await page.waitForFunction(theme => document.getElementById('app').dataset.theme === theme, theme);
    const trigger = page.getByRole('combobox', { name: '自定义比较基准' }); await trigger.click();
    assert.equal(await page.locator('.cg-select-content').evaluate(element => getComputedStyle(element).getPropertyValue('--canvas').trim()), await page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--canvas').trim()));
    await page.keyboard.press('Escape'); await settleVisualTransitions(page);
    const contrasts = await page.locator('.dl.add,.dl.del').evaluateAll(rows => {
      const context = document.createElement('canvas').getContext('2d');
      const luminance = color => { context.fillStyle = color; context.fillRect(0, 0, 1, 1); const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => channel / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4); return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722; };
      return rows.map(row => { const background = luminance(getComputedStyle(row).backgroundColor), foreground = luminance(getComputedStyle(row.querySelector('.code')).color); return (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05); });
    });
    assert.ok(contrasts.every(ratio => ratio >= 4.5), theme + ' Diff 正文对比度：' + contrasts);
    await page.screenshot({ path: join(output, theme + '.png') }); await page.getByRole('button', { name: '切换主题', exact: true }).click();
  });
  await check('减少动态模式和大字号保留', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); await page.getByRole('button', { name: '切换字号', exact: true }).click();
    assert.equal(await page.locator('.response-markdown').first().evaluate(element => getComputedStyle(element).fontSize), '17px');
    await page.getByRole('combobox', { name: '自定义比较基准' }).click(); assert.equal(await page.locator('.cg-select-content').evaluate(element => getComputedStyle(element).animationName), 'none'); await page.keyboard.press('Escape');
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally { await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); await server?.close(); console.log(JSON.stringify(report, null, 2)); }
