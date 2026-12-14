import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const output = new URL('../../.dgb-local/model-routing-ui/', import.meta.url);
mkdirSync(output, { recursive: true });
try {
  const page = await browser.newPage();
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420');
  await page.locator('#chatInput').waitFor();
  await page.evaluate(async () => {
    localStorage.setItem('codeghost.provider-config.v1', JSON.stringify({ providers: { qwen: { models: ['fixture-strong', 'fixture-cheap'], enabled: true } } }));
    window.__TAURI__ = { core: { invoke: async cmd => cmd === 'get_api_key' ? 'fixture-key' : null } };
  });
  await page.getByRole('button', { name: '打开模型中心', exact: true }).click();
  await page.locator('.mm-routing-head').click();
  assert.match(await page.getByLabel('接入点健康状态').innerText(), /closed.*P50/s);
  await page.locator('#cheap-model-route option[value="qwen::fixture-cheap"]').waitFor({ state: 'attached' });
  await page.locator('#cheap-model-route').selectOption('qwen::fixture-cheap');
  await page.getByRole('button', { name: '保存路由策略', exact: true }).click();
  assert.deepEqual(await page.evaluate(async () => (await import('/src/api/providerConfig.ts')).getModelRoutingConfig().cheapModel), { providerId: 'qwen', model: 'fixture-cheap' });
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#cheap-model-route').scrollIntoViewIfNeeded();
    assert(await page.locator('#cheap-model-route').evaluate(element => element.getBoundingClientRect().right <= innerWidth));
    await page.screenshot({ path: new URL(`routing-${width}.png`, output).pathname.replace(/^\/(\w:)/, '$1') });
  }
  console.log('PASS model routing real component: selectable cheap model, saved configuration, desktop layout');
} finally { await browser.close(); }
