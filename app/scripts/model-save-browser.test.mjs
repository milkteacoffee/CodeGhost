import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(app, '../.dgb-local/model-save-20261207/browser');
await mkdir(out, { recursive: true });
const entry = path.resolve(app, '.dgb-local/model-save-20261207/index.html');
await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><meta charset="utf-8"><script type="module" src="/src/__tests__/model-save.browser.tsx"></script>');
const built = await build({ root: app, envDir: false, publicDir: false, configFile: false, plugins: [react(), tailwindcss()],
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, sourcemap: true, rollupOptions: { input: entry } } });
const files = new Map(built.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
files.set('icon-codeghost.svg', await readFile(path.join(app, 'public/icon-codeghost.svg')));
for (const [name, content] of files) if (name.endsWith('.map')) await writeFile(path.join(out, path.basename(name)), content);
const html = [...files.keys()].find(name => name.endsWith('.html'));
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost'), name = url.pathname === '/' ? html : url.pathname.slice(1);
  res.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'text/html;charset=utf-8');
  res.end(files.get(name) || '');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { checks: [], errors: [], external: [], scope: '真实Chrome/Shell/模型抽屉与IDE设置；合成凭据、存储和IPC，不访问个人配置或真实Provider' };
let browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS', name); };
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const resetWrites = () => page.evaluate(() => { window.__saveWire.writes = []; });
const countWrites = () => page.evaluate(() => window.__saveWire.writes.length);
const openPc = async () => {
  await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'models', mmProvider: 'oneapi-fixture' } }));
  await page.locator('#model-api-key').waitFor();
  await page.waitForFunction(() => !document.querySelector('#model-api-key')?.disabled && document.querySelector('#model-api-key')?.value.startsWith('synthetic-'));
};
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await page.addInitScript(interactionBackendFixture);
  await page.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__saveWire = { writes: [], catalog: 0, fail: false };
    const keys = new Map([['oneapi-fixture', 'synthetic-model-key'], ['oneapi-fixture-group', 'synthetic-group-key']]);
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return keys.get(args.providerId) ?? '';
      if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: keys.has(id) }));
      if (command === 'set_api_key') { if (!args.apiKey.startsWith('synthetic-')) throw new Error('禁止非合成密钥'); keys.set(args.providerId, args.apiKey); return null; }
      if (command.startsWith('persistent_kv_') && args.key === 'codeghost.provider-config.v1' && ['persistent_kv_set', 'persistent_kv_compare_exchange', 'persistent_kv_compare_exchange_guarded'].includes(command)) {
        if (window.__saveWire.fail) throw new Error('合成存储不可用');
        window.__saveWire.writes.push(command);
      }
      if (command === 'discover_model_catalog') {
        window.__saveWire.catalog++;
        return [{ id: 'fixture-chat', capabilities: { tools: true } }, { id: 'fixture-new', capabilities: { vision: true } }];
      }
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (report.external.push(route.request().url()), route.abort()));
  await page.coverage.startJSCoverage(); await page.goto(origin + '/');
  await page.waitForFunction(() => window.__models && window.__modelSave);
  await page.clock.install();
  await check('PC连续输入与切字段不保存，最后一次输入10秒后仅保存最新稿', async () => {
    await openPc(); await resetWrites();
    await page.locator('#provider-display-name').fill('合成中转站 A');
    await page.locator('#model-base-url').focus(); await settle(); assert.equal(await countWrites(), 0);
    await page.clock.fastForward(9000); assert.equal(await countWrites(), 0);
    await page.locator('#provider-display-name').fill('合成中转站 B');
    await page.clock.fastForward(9000); assert.equal(await countWrites(), 0);
    await page.clock.fastForward(1100);
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName === '合成中转站 B');
    assert.equal(await countWrites(), 1);
    await page.screenshot({ path: path.join(out, 'pc-model-save.png') });
  });
  await check('PC切页与关闭设置立即保存，不丢最后一稿', async () => {
    await page.locator('#provider-display-name').fill('切页保存');
    await page.locator('#settings-tab-general').click();
    await page.waitForFunction(() => !document.querySelector('.settings-models'));
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName), '切页保存');
    await openPc(); await page.locator('#provider-display-name').fill('关闭保存');
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.settings-workspace'));
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName), '关闭保存');
  });
  await check('PC模型抽屉关闭即时保存，校验失败保留抽屉与输入，修正后可关闭', async () => {
    await openPc(); await page.getByRole('button', { name: '编辑 fixture-chat 的能力', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'fixture-chat 上下文窗口', exact: true });
    await input.fill('64K'); await resetWrites();
    await page.getByRole('button', { name: '关闭模型设置', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.memory-drawer'));
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities['fixture-chat'].contextTokens), 64000);
    await page.locator('#model-base-url').fill('invalid-url');
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    assert.equal(await page.locator('.settings-models').count(), 1);
    assert.equal(await page.locator('#model-base-url').inputValue(), 'invalid-url');
    await page.locator('#model-base-url').fill('https://relay.example.test/v1');
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.settings-workspace'));
  });
  await check('模型浮层只有一个刷新入口，一次操作重新读取配置并拉取目录，保留选中模型', async () => {
    await page.locator('.sel-model').click();
    assert.equal(await page.locator('.model-picker-toolbar button').count(), 1);
    const before = await page.evaluate(() => window.__saveWire.catalog);
    await page.getByRole('button', { name: '刷新供应商与模型', exact: true }).click();
    await page.waitForFunction(before => window.__saveWire.catalog > before, before);
    await page.waitForFunction(() => !document.querySelector('[aria-label="刷新供应商与模型"]')?.disabled);
    assert.equal(await page.evaluate(() => window.__models.snapshot().model), 'fixture-chat');
    await page.keyboard.press('Escape');
  });
  await check('IDE模型编辑同样10秒静默保存，切字段不落盘，返回立即保存', async () => {
    await page.evaluate(() => window.__modelSave.mountIde());
    await page.getByRole('button', { name: '编辑供应商 关闭保存 · 默认分组', exact: true }).click();
    const name = page.getByRole('textbox', { name: '供应商名称', exact: true });
    await name.fill('IDE草稿1'); await page.getByRole('textbox', { name: '服务地址', exact: true }).focus();
    await settle(); const before = await page.evaluate(() => window.__modelSave.controls.calls.filter(item => item.action === 'saveProvider').length);
    await page.clock.fastForward(9000);
    assert.equal(await page.evaluate(() => window.__modelSave.controls.calls.filter(item => item.action === 'saveProvider').length), before);
    await name.fill('IDE草稿2'); await page.clock.fastForward(9000);
    assert.equal(await page.evaluate(() => window.__modelSave.controls.calls.filter(item => item.action === 'saveProvider').length), before);
    await page.clock.fastForward(1100);
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName === 'IDE草稿2');
    await name.fill('IDE关闭保存'); await page.getByRole('button', { name: '返回对话', exact: true }).click();
    await page.getByText('设置已关闭', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName), 'IDE关闭保存');
  });
  await check('IDE保存失败时切页保持原表单，修正重试后再切页；刷新入口去重', async () => {
    await page.evaluate(() => window.__modelSave.mountIde());
    await page.getByRole('button', { name: '编辑供应商 IDE关闭保存 · 默认分组', exact: true }).click();
    await page.getByRole('textbox', { name: '供应商名称', exact: true }).fill('IDE失败草稿');
    await page.evaluate(() => { window.__modelSave.controls.fail = true; });
    await page.locator('.ide-settings nav').getByRole('button', { name: '外观', exact: true }).click();
    await page.getByText('合成保存失败，草稿保留', { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('textbox', { name: '供应商名称', exact: true }).inputValue(), 'IDE失败草稿');
    await page.evaluate(() => { window.__modelSave.controls.fail = false; });
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').displayName === 'IDE失败草稿');
    await page.locator('.ide-settings nav').getByRole('button', { name: '外观', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.provider-editor'));
    await page.screenshot({ path: path.join(out, 'ide-model-save.png') });
    await page.evaluate(() => window.__modelSave.mountIde(true));
    await page.getByRole('button', { name: '执行模型', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '刷新供应商与模型', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: '刷新模型目录', exact: true }).count(), 0);
  });
  report.coverage = await page.coverage.stopJSCoverage();
  await writeFile(path.join(out, 'coverage.json'), JSON.stringify(report.coverage)); delete report.coverage;
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; if (page) await page.screenshot({ path: path.join(out, 'failure.png') }); throw error; }
finally { await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); await new Promise(resolve => server.close(resolve)); }
console.log(JSON.stringify({ status: report.status, checks: report.checks.length, output: out }));
