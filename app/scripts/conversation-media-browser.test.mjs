import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'coverage', 'conversation-generation-20261104', 'media-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], blocked: [], scope: '真实TaskArtifacts内嵌预览，合成媒体与IPC；无真实上游或凭据' };
const coverage = [];
let server, browser, context, page;
const visit = async query => {
  if (page) { coverage.push(...await page.coverage.stopJSCoverage()); await page.close(); }
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(report.origin + '/conversation-media?inline=1&' + query);
};
const check = async (name, operation) => { await operation(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    cacheDir: path.join(output, 'vite-cache'), appType: 'custom', plugins: [react()],
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/conversation-media', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/conversation-media',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/generation-preview.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); report.origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === report.origin) return route.continue();
    report.blocked.push(route.request().url()); return route.abort();
  });
  await check('对话音频自动显示播放控件，不自动播放，无上游请求', async () => {
    await visit('kind=audio'); await page.getByLabel('音频产物预览', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
    assert.ok(await page.locator('audio').evaluate(element => element.duration > 0 && element.paused && !element.autoplay));
    assert.equal(await page.getByRole('button', { name: '预览音频', exact: true }).count(), 0);
    await page.screenshot({ path: path.join(output, 'inline-audio.png'), fullPage: true });
  });
  await check('对话视频校验SHA-256与大小，预览可解码；卸载释放Blob，恢复重新读取', async () => {
    await visit('kind=video'); await page.getByLabel('生成视频预览', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    assert.ok(await page.locator('video').evaluate(element => element.videoWidth > 0 && element.paused && !element.autoplay));
    const original = await page.locator('video').getAttribute('src'); assert.match(original, /^blob:/);
    const binding = await page.evaluate(() => ({ call: window.__previewFixture.calls.find(item => item.command === 'read_generated_video_preview'),
      artifact: window.__previewFixture.outcome.result.result.succeeded[0] }));
    assert.equal(binding.call.expectedSha256, binding.artifact.sha256); assert.equal(binding.call.expectedSize, binding.artifact.bytes);
    assert.equal(binding.call.workspacePath, 'D:/synthetic');
    await page.screenshot({ path: path.join(output, 'inline-video.png'), fullPage: true });
    await page.getByRole('button', { name: '暂停页面预览', exact: true }).click();
    assert.equal(await page.locator('video').count(), 0);
    assert.ok(await page.evaluate(url => window.__previewFixture.revoked.includes(url), original));
    await page.getByRole('button', { name: '恢复页面预览', exact: true }).click(); await page.locator('video').waitFor();
    assert.notEqual(await page.locator('video').getAttribute('src'), original);
    await page.evaluate(() => { window.__previewFixture.tamper = true; });
    await page.getByRole('button', { name: '重新读取预览', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'SHA-256' }).waitFor(); assert.equal(await page.locator('video').count(), 0);
  });
  await check('读取失败和音视频解码失败如实提示，不伪造预览，不重新生成', async () => {
    await visit('kind=audio&failure=read'); await page.getByRole('status').filter({ hasText: '无法预览' }).waitFor();
    assert.equal(await page.locator('audio').count(), 0);
    for (const kind of ['audio', 'video']) {
      await visit('kind=' + kind + '&failure=decode');
      await page.getByRole('status').filter({ hasText: '无法解码' }).waitFor();
      assert.equal(await page.locator(kind).count(), 0);
    }
  });
  await check('缺可见性观察器时正常预览；迟到视频读取在卸载后释放，不串台', async () => {
    await visit('kind=audio&no-observer=1'); await page.getByLabel('音频产物预览', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
    await visit('kind=video'); await page.getByLabel('生成视频预览', { exact: true }).waitFor();
    await page.getByRole('button', { name: '暂停页面预览', exact: true }).click();
    await page.evaluate(() => { window.__previewFixture.readDelay = 600; });
    const before = await page.evaluate(() => window.__previewFixture.calls.length);
    const created = await page.evaluate(() => window.__previewFixture.created.length);
    await page.getByRole('button', { name: '恢复页面预览', exact: true }).click();
    await page.waitForFunction(before => window.__previewFixture.calls.length > before, before);
    await page.getByRole('button', { name: '暂停页面预览', exact: true }).click();
    await page.waitForFunction(created => window.__previewFixture.created.length > created
      && window.__previewFixture.created.every(url => window.__previewFixture.revoked.includes(url)), created);
    assert.equal(await page.locator('video').count(), 0);
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.blocked, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  await page?.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {});
} finally {
  if (page) coverage.push(...await page.coverage.stopJSCoverage().catch(() => []));
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverage));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close(); console.log(JSON.stringify({ output, ...report }, null, 2));
}
