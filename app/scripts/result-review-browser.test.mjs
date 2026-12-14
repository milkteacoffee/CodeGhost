import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(environment.repositoryRoot, process.env.CODEGHOST_RESULT_REVIEW_EVIDENCE || '.dgb-local/result-review-20261205/browser');
await mkdir(output, { recursive: true });
const report = { status: 'partial', scope: '真实React/Chrome，合成IPC；原生文件及IDE另验', checks: [], errors: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/result-review', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/result-review',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/result-review.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'zh-CN' });
  await context.addInitScript(interactionBackendFixture);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/result-review');
  const disclosure = () => page.locator('.cg-result-review > summary');
  await check('右栏仅文件与网页，键盘循环正确，折叠结果不发差异读取', async () => {
    await disclosure().waitFor();
    assert.deepEqual(await page.getByRole('tab').allTextContents(), ['工作区文件', '网页预览']);
    assert.equal(await page.evaluate(() => window.__resultReviewFixture.calls.filter(call => call.command === 'get_task_changes').length), 0);
    await page.getByRole('tab', { name: '工作区文件' }).focus(); await page.keyboard.press('ArrowLeft');
    assert.equal(await page.getByRole('tab', { name: '网页预览' }).getAttribute('aria-selected'), 'true');
  });
  await check('展开结果展示类型颜色，部分比较仍拒绝批量写入', async () => {
    await disclosure().click(); await page.getByRole('button', { name: 'large.md', exact: true }).waitFor();
    const colors = await page.locator('.cg-result-file-path').evaluateAll(elements => elements.map(element => getComputedStyle(element).color));
    assert.ok(new Set(colors).size >= 4);
    assert.equal(await page.getByRole('button', { name: '全部保留', exact: true }).isDisabled(), true);
    await page.getByRole('tab', { name: '工作区文件' }).click();
    await page.screenshot({ path: path.join(output, 'pc-result-review.png') });
  });
  await check('关闭预览后迟到的分页不能重开窗口或污染后续正文', async () => {
    await page.getByRole('button', { name: 'large.md', exact: true }).click();
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByText(/头部中文/).waitFor();
    await page.evaluate(() => { window.__resultReviewFixture.hold = true; });
    await page.getByRole('button', { name: '下一页文件', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__resultReviewFixture.pending));
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await page.evaluate(() => window.__resultReviewFixture.pending());
    assert.equal(await page.getByRole('region', { name: '文件内容（本页行号）' }).count(), 0);
  });
  await check('不能完整比较的大文件仍能打开当前正文并翻页，无须模型', async () => {
    await page.getByRole('button', { name: 'large.md', exact: true }).click();
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByRole('region', { name: '文件内容（本页行号）' }).waitFor();
    await page.getByText(/头部中文/).waitFor();
    let pages = 1;
    while (!(await page.getByRole('button', { name: '下一页文件', exact: true }).isDisabled()) && pages < 100) {
      await page.getByRole('button', { name: '下一页文件', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('[aria-label="上一页文件"]')?.disabled);
      await page.getByRole('region', { name: '文件内容（本页行号）' }).waitFor(); pages++;
    }
    assert.ok(pages > 60 && pages < 100); await page.getByText(/END_OF_LARGE_FILE/).waitFor();
    assert.equal(await page.getByRole('button', { name: '下一页文件', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '上一页文件', exact: true }).click();
    await page.getByRole('region', { name: '文件内容（本页行号）' }).waitFor();
  });
  await check('原始内容独立分页、修订冲突明确提示且允许重新读取', async () => {
    await page.getByRole('button', { name: '修改前文件', exact: true }).click();
    await page.getByText(/头部中文/).waitFor();
    await page.evaluate(() => { window.__resultReviewFixture.failPage = true; });
    await page.getByRole('button', { name: '下一页文件', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '文件已变化' }).waitFor();
    await page.getByRole('button', { name: '重新读取文件', exact: true }).click();
    await page.getByText(/头部中文/).waitFor();
    await page.screenshot({ path: path.join(output, 'pc-large-preview.png') });
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  });
  await check('收起卸载审查，重新展开按需读取且保留正式结论', async () => {
    await disclosure().click(); await page.waitForFunction(() => !document.querySelector('.task-change-files'));
    assert.equal(await page.locator('.task-change-files').count(), 0);
    await page.getByText('完整正式结论保留。', { exact: true }).waitFor();
    await disclosure().click(); await page.getByRole('button', { name: 'large.md', exact: true }).waitFor();
  });
  await check('IDE复用折叠卡片，元数据列表按需获取真实差异，正文走本地分页', async () => {
    await page.locator('#switch-host').click(); await disclosure().waitFor();
    assert.equal(await page.locator('.task-change-files').count(), 0);
    await disclosure().click(); await page.getByRole('button', { name: 'main.ts', exact: true }).click();
    await page.getByRole('region', { name: 'main.ts 的代码差异' }).waitFor();
    assert.ok(await page.locator('.task-diff-row.add').count());
    await page.getByRole('button', { name: '当前文件', exact: true }).click(); await page.getByText(/头部中文/).waitFor();
    await page.screenshot({ path: path.join(output, 'ide-large-preview.png') });
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    assert.ok(await page.evaluate(() => window.__resultReviewFixture.calls.some(call => call.command === 'ide' && call.args.payload.action === 'filePage')));
  });
  await check('IDE拒绝错文件差异回执，错误可见且当前正文仍可独立读取', async () => {
    await page.evaluate(() => { window.__resultReviewFixture.diffFault = true; });
    await page.getByRole('button', { name: 'main.ts', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '差异内容回执无效' }).waitFor();
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByText(/头部中文/).waitFor();
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  });
  assert.deepEqual(report.errors, []); report.status = 'passed';
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  try {
    const coverage = await Promise.race([page.coverage.stopJSCoverage(), new Promise((_, reject) =>
      setTimeout(() => reject(new Error('覆盖采集超时，保留行为断言与已有覆盖证据')), 15000))]);
    await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverage));
  } catch (error) { report.coverageWarning = String(error); }
} catch (error) { report.error = String(error.stack ?? error); process.exitCode = 1; }
finally {
  if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await Promise.race([browser?.close(), new Promise(resolve => setTimeout(resolve, 5000))]);
  server?.httpServer?.closeAllConnections();
  await Promise.race([server?.close(), new Promise(resolve => setTimeout(resolve, 1000))]);
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
process.exit(process.exitCode ?? 0);
