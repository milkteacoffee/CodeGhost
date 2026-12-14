import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const page = await browser.newPage();
  const remote = [];
  await page.route('https://web-fetch-resource.invalid/**', route => { remote.push(route.request().url()); return route.abort(); });
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420');
  const result = await page.evaluate(async () => {
    const { htmlToReadableText } = await import('/src/api/webContext.ts');
    return htmlToReadableText('<title>Docs</title><script>window.webFetchExecuted=true</script><style>hidden</style><img src="https://web-fetch-resource.invalid/image"><iframe src="https://web-fetch-resource.invalid/frame">bad</iframe><p>First</p><p>Second &amp; last</p>');
  });
  await page.waitForTimeout(150);
  assert.deepEqual(result, { title: 'Docs', text: 'Docs First Second & last' });
  assert.equal(await page.evaluate(() => window.webFetchExecuted), undefined);
  assert.equal(remote.length, 0, 'Inert parsing must not load images or frames');
  console.log('PASS browser HTML parser: text separation, entities, no scripts or resource requests');
} finally { await browser.close(); }
