import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const output = fileURLToPath(new URL('../../.dgb-local/persistence-ui/', import.meta.url));
mkdirSync(output, { recursive: true });
try {
  const page = await browser.newPage();
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420');
  await page.locator('#chatInput').waitFor();
  await page.evaluate(async () => {
    window.kvFails = true;
    window.kvDisk = new Map();
    window.__TAURI__ = { core: { invoke: async (cmd, args) => {
      if (cmd === 'get_api_key') return 'fixture-key';
      if (cmd === 'persistent_kv_list') return [...window.kvDisk].map(([key, value]) => ({ key, value }));
      if (cmd === 'persistent_kv_migrate_secrets') return 0;
      if (cmd === 'persistent_kv_set') { if (window.kvFails) throw new Error('fixture disk full'); window.kvDisk.set(args.key, args.value); }
      return null;
    } } };
  });
  await page.getByRole('button', { name: '打开模型中心', exact: true }).click();
  await page.locator('.mm-routing-head').click();
  await page.getByRole('button', { name: '保存路由策略', exact: true }).click();
  await page.getByRole('button', { name: '关闭模型中心', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '原生存储写入失败' }).waitFor();
  const input = await page.locator('#chatInput').boundingBox();
  const status = await page.locator('.persistence-status').boundingBox();
  assert(input.y + input.height <= status.y, 'Status band does not cover the input');
  await page.screenshot({ path: `${output}/write-failure.png` });
  await page.evaluate(() => { window.kvFails = false; });
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await page.locator('.persistence-status').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => JSON.parse(window.kvDisk.get('codeghost.model-routing.v1')).strategy), 'standard');
  console.log('PASS persistence real component: failure visible, no input overlap, retry writes and clears status');
} finally { await browser.close(); }
