import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

assert.ok(process.env.CODEGHOST_BROWSER_TEST_DRIVER, '必须显式提供本机Puppeteer入口，不下载测试依赖');
const { default: puppeteer } = await import(pathToFileURL(resolve(process.env.CODEGHOST_BROWSER_TEST_DRIVER)).href);
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || '../.dgb-local/超越计划-第三批-20260920/任务J/browser-r1');
await mkdir(evidence, { recursive: true });
const server = await createServer({ appType: 'custom', server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/__generation_test__', async (_request, response, next) => {
  try {
    const html = await server.transformIndexHtml('/__generation_test__', '<!doctype html><meta charset="utf-8"><script type="module" src="/src/__tests__/generation-settings.browser.tsx"></script>');
    response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
  } catch (error) { next(error); }
});
let browser;
try {
  await server.listen();
  browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 900 });
  await page.coverage.startJSCoverage({ includeRawScriptCoverage: true });
  const errors = []; const externalRequests = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('request', request => { if (!/^(?:http:\/\/127\.0\.0\.1:|data:|about:)/.test(request.url())) externalRequests.push(request.url()); });
  await page.goto(`${server.resolvedUrls.local[0]}__generation_test__`);
  await page.waitForFunction(() => Boolean(document.querySelector('#result')?.textContent), { timeout: 20000 });
  const report = await page.$eval('#result', element => JSON.parse(element.textContent));
  await writeFile(resolve(evidence, 'browser-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.pageErrors = errors; report.externalRequests = externalRequests;
  await writeFile(resolve(evidence, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(report.status, 'passed', report.error); assert.deepEqual(errors, []); assert.deepEqual(externalRequests, []);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await writeFile(resolve(evidence, 'failure.json'), JSON.stringify({ status: 'failed', error: String(error) }, null, 2));
  throw error;
} finally { await browser?.close(); await server.close(); }
