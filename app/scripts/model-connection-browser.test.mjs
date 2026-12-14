import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_MODEL_CONNECTION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'model-connection-20261110', 'browser'));
await mkdir(output, { recursive: true });
const report = { scope: '真实ModalModels与行内测试组件；独立合成凭据、KV和SSE，不接触个人配置/付费上游，不是准确EXE验收', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { console.log('START ' + name); await run(); report.checks.push(name); console.log('PASS ' + name); };
const testButton = model => page.getByRole('button', { name: '测试连接 ' + model, exact: true });
const result = model => page.getByRole('status', { name: model + ' 连接测试结果', exact: true });
const choose = async (id, name) => {
  await page.locator(id).scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator(id).click();
  const option = page.getByRole('option', { name, exact: true }); await option.waitFor({ state: 'visible' });
  const bounds = await option.boundingBox(); assert.ok(bounds); await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/model-connection-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/model-connection-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-connection.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return args.providerId === 'oneapi-probe-station-group' ? 'synthetic-group-key' : args.providerId === 'oneapi-probe-station' ? 'synthetic-saved-key' : '';
      if (command === 'set_api_key') throw new Error('本测试禁止保存凭据');
      if (command === 'discover_model_catalog') return ['model-alpha', 'model-beta', 'gpt-image-1', 'video-model', 'audio-model', 'native-image-model'].map(id => ({ id, capabilities: id === 'native-image-model' ? { outputTypes: ['text', 'image'] } : {} }));
      return original(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    const wire = { mode: 'success', requests: [], aborted: 0, release: undefined };
    window.__connectionWire = wire;
    window.fetch = async (url, init) => {
      if (!/^https:\/\/(?:saved|draft|group)\.example\.test\//.test(String(url))) throw new Error('禁止非合成探活');
      const body = JSON.parse(init.body); wire.requests.push({ url: String(url), body, headers: Object.fromEntries(new Headers(init.headers)) });
      const frames = String(url).endsWith('/responses') ? [
        { type: 'response.output_text.delta', delta: 'OK' },
        { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 2, output_tokens: 1 } } },
      ] : String(url).endsWith('/messages') ? [
        { type: 'message_start', message: { usage: { input_tokens: 2 } } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
      ] : [{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }];
      const response = () => new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n');
      if (wire.mode === 'failure') return new Response(new Headers(init.headers).get('authorization') + ' ' + new Headers(init.headers).get('x-group'), { status: 401 });
      if (wire.mode === 'pending') return new Promise((resolve, reject) => {
        wire.release = () => resolve(response());
        init.signal.addEventListener('abort', () => { wire.aborted += 1; reject(init.signal.reason); }, { once: true });
      });
      return response();
    };
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/model-connection-preview'); await page.locator('#model-api-key').waitFor();
  await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-saved-key');
  await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
  const baseline = await page.evaluate(() => ({ config: window.__probe.rawConfig(), model: window.__probe.snapshot().model, providerId: window.__probe.snapshot().providerId }));
  await check('每条文本模型都有可见独立测试按钮；不修改默认或勾选', async () => {
    for (const model of ['model-alpha', 'model-beta']) assert.equal(await testButton(model).isEnabled(), true);
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
    assert.match(await result('model-beta').innerText(), /\d+ ms/);
    assert.equal(await result('model-alpha').count(), 0);
    const actual = await page.evaluate(() => ({ config: window.__probe.rawConfig(), model: window.__probe.snapshot().model, providerId: window.__probe.snapshot().providerId,
      request: window.__connectionWire.requests.at(-1), ledger: window.__probe.ledger().entries }));
    assert.equal(actual.config, baseline.config); assert.equal(actual.model, baseline.model); assert.equal(actual.providerId, baseline.providerId);
    assert.equal(actual.request.body.model, 'model-beta'); assert.equal(actual.request.body.max_tokens, 1);
    assert.equal(actual.ledger.find(row => row.model === 'model-beta')?.purpose, 'probe');
    assert.ok(actual.ledger.find(row => row.model === 'model-beta')?.cost > 0);
  });
  await check('已有供应商级连接与编程测试入口仍可用，准确指向原默认模型', async () => {
    assert.equal(await page.locator('.mm-diagnostics').getAttribute('open'), null);
    await page.locator('.mm-diagnostics > summary').click();
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.waitForFunction(() => window.__connectionWire.requests.at(-1)?.body.model === 'model-alpha');
    await page.waitForFunction(() => !document.querySelector('[aria-label="测试连接"]').disabled);
    await page.getByRole('button', { name: '测试编程工具', exact: true }).click();
    await page.getByRole('alert', { name: '配置测试未通过', exact: true }).waitFor();
    assert.match(await page.getByRole('alert', { name: '配置测试未通过', exact: true }).innerText(), /未通过编程工具测试/);
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.body.model, 'model-alpha'); assert.ok(request.body.tools.length > 0);
  });
  const draftBaseline = await page.evaluate(() => window.__probe.rawConfig());
  await check('生成专用模型明确未验证；可聊天多模态模型可测试', async () => {
    for (const model of ['gpt-image-1', 'video-model', 'audio-model']) {
      assert.equal(await testButton(model).isDisabled(), true);
      assert.match(await testButton(model).getAttribute('title'), /需要实际生成/);
    }
    assert.equal(await page.getByText('需实际生成验证', { exact: true }).count(), 3);
    await testButton('native-image-model').click(); await result('native-image-model').filter({ hasText: '连接正常' }).waitFor();
  });
  await check('当前未保存URL、密钥与请求头生效，草稿变化清除旧结果', async () => {
    await page.locator('#model-base-url').fill('https://draft.example.test/v1');
    assert.equal(await result('model-beta').count(), 0);
    await page.locator('#model-api-key').fill('synthetic-draft-key');
    await page.locator('.mm-adv-toggle').click();
    await page.getByRole('textbox', { name: '请求头 1 名称', exact: true }).fill('X-Group');
    await page.getByRole('textbox', { name: '请求头 1 值', exact: true }).fill('synthetic-draft-header');
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.url, 'https://draft.example.test/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer synthetic-draft-key'); assert.equal(request.headers['x-group'], 'synthetic-draft-header');
    assert.equal(await page.evaluate(() => window.__probe.rawConfig()), draftBaseline);
  });
  await check('失败就地呈现且详情脱敏；允许手动重试，不连带其他行', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'failure'; });
    await testButton('model-alpha').click(); await result('model-alpha').filter({ hasText: '密钥' }).waitFor();
    await result('model-alpha').locator('summary').click();
    assert.doesNotMatch(await result('model-alpha').innerText(), /synthetic-(?:saved|draft)-(?:key|header)/);
    assert.equal(await testButton('model-alpha').innerText(), '重试连接');
    assert.match(await result('model-beta').innerText(), /连接正常/);
    await page.locator('.mm-model-selection').screenshot({ path: path.join(output, 'failure-and-success.png') });
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await testButton('model-alpha').click(); await result('model-alpha').filter({ hasText: '连接正常' }).waitFor();
  });
  await check('在途可取消，其他行及旧供应商测试禁用，不阻塞配置编辑', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'pending'; });
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    assert.equal(await testButton('model-alpha').isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '测试连接', exact: true }).isDisabled(), true);
    assert.equal(await page.locator('#model-base-url').isEnabled(), true);
    await page.getByRole('button', { name: '取消测试 model-beta', exact: true }).click(); await result('model-beta').filter({ hasText: '已取消' }).waitFor();
    assert.equal(await testButton('model-alpha').isEnabled(), true);
    assert.ok(await page.evaluate(() => window.__connectionWire.aborted > 0));
  });
  await check('修改配置取消旧请求，迟到返回不能串写新配置', async () => {
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    await page.locator('#model-api-key').fill('synthetic-new-draft-key');
    await page.evaluate(() => window.__connectionWire.release?.());
    assert.equal(await result('model-beta').count(), 0);
    assert.equal(await testButton('model-beta').isEnabled(), true);
  });
  await check('换密钥分组自动停止在途，结果与密钥隔离、网关协议继承', async () => {
    await testButton('model-alpha').click(); await result('model-alpha').filter({ hasText: '测试中' }).waitFor();
    page.once('dialog', dialog => dialog.accept()); await choose('#provider-key-group', '第二密钥组');
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-group-key');
    assert.equal(await result('model-alpha').count(), 0);
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await testButton('model-alpha').click(); await result('model-alpha').filter({ hasText: '连接正常' }).waitFor();
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.url, 'https://saved.example.test/v1/chat/completions'); assert.equal(request.body.model, 'model-alpha');
    assert.equal(request.headers.authorization, 'Bearer synthetic-group-key'); assert.equal(request.body.max_tokens, 1);
  });
  await check('清空密钥不能发送，离开设置取消请求且重新打开没有旧结果', async () => {
    await page.locator('#model-api-key').fill(''); assert.equal(await testButton('model-alpha').isDisabled(), true);
    await page.locator('#model-api-key').fill('synthetic-group-key');
    await page.evaluate(() => { window.__connectionWire.mode = 'pending'; });
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    const before = await page.evaluate(() => window.__connectionWire.aborted);
    await page.getByRole('button', { name: '离开模型设置', exact: true }).click();
    await page.waitForFunction(before => window.__connectionWire.aborted > before, before);
    await page.getByRole('button', { name: '返回模型设置', exact: true }).click(); await testButton('model-beta').waitFor();
    assert.equal(await result('model-beta').count(), 0);
  });
  await check('桌面双主题及110%页面缩放无横向溢出、按钮可见', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await testButton('model-beta').click(); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', 1], [1100, 850, 'light', 1.1]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ theme, zoom }) => { document.querySelector('#app').setAttribute('data-theme', theme); document.body.style.zoom = String(zoom); }, { theme, zoom });
      const group = page.getByRole('group', { name: '模型列表', exact: true });
      assert.equal(await group.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
      await testButton('model-beta').scrollIntoViewIfNeeded(); assert.equal(await testButton('model-beta').isVisible(), true);
      await group.screenshot({ path: path.join(output, 'desktop-' + width + '-' + theme + '.png') });
    }
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.unknownIpc = await page.evaluate(() => window.__interactionBackend.unknown); assert.deepEqual(report.unknownIpc, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png') }); throw error; }
finally {
  if (page) await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }, null, 2));
}
