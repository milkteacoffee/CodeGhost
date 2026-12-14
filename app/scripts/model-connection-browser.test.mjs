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
const confirmation = () => page.getByRole('dialog', { name: '确认发送测试请求' });
const confirmTest = () => confirmation().getByRole('button', { name: '确认发送', exact: true }).click();
const sendTest = async model => {
  await testButton(model).click();
  assert.ok((await confirmation().innerText()).includes(model));
  await confirmTest();
};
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
    const keys = new Map([['oneapi-probe-station', 'synthetic-saved-key'], ['oneapi-probe-station-group', 'synthetic-group-key']]);
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return keys.get(args.providerId) ?? '';
      if (command === 'set_api_key') {
        if (!args.apiKey.startsWith('synthetic-')) throw Error('禁止非合成密钥');
        keys.set(args.providerId, args.apiKey);
        return;
      }
      if (command === 'model_trace_policy') return { mode: 'off', retentionDays: 30 };
      if (command === 'discover_model_catalog' && wire.catalog) {
        if (wire.catalog === 'empty') return [];
        if (wire.catalog === 'removed') return [{ id: 'model-beta', capabilities: {} }];
        throw Error('API_' + wire.catalog);
      }
      if (command === 'delete_api_key') { keys.delete(args.providerId); return; }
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
      ] : [{ model: 'upstream-v1', choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }];
      if (wire.mode === 'tool') {
        const nonce = JSON.parse(body.messages[0].content.match(/nonce ("[^"]+")/)[1]);
        frames.splice(0, frames.length, { model: 'upstream-v2', choices: [{ finish_reason: 'tool_calls',
          delta: { tool_calls: [{ id: 'test', index: 0, type: 'function', function: {
            name: 'codeghost_development_probe', arguments: JSON.stringify({ nonce, code: 'export const answer = 42;' }),
          } }] } }], usage: { prompt_tokens: 9, completion_tokens: 27 } });
      }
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
  page.setDefaultTimeout(7000);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/model-connection-preview'); await page.locator('#model-api-key').waitFor();
  await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-saved-key');
  await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
  const baseline = await page.evaluate(() => ({ config: window.__probe.rawConfig(), model: window.__probe.snapshot().model, providerId: window.__probe.snapshot().providerId }));
  await check('目录读取与取消确认均不生成推理请求，默认焦点为取消', async () => {
    assert.equal(await page.evaluate(() => window.__connectionWire.requests.length), 0);
    await testButton('model-beta').click();
    const dialog = confirmation();
    const text = await dialog.innerText();
    await dialog.screenshot({ path: path.join(output, 'confirm.png') });
    assert.match(text, /saved\.example\.test/);
    assert.match(text, /金额未知/);
    assert.doesNotMatch(text, /synthetic-saved-key/);
    await page.waitForFunction(() => document.activeElement?.textContent === '取消');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__connectionWire.requests.length), 0);
  });
  await check('每条文本模型都有可见独立测试按钮；不修改默认或勾选', async () => {
    for (const model of ['model-alpha', 'model-beta']) assert.equal(await testButton(model).isEnabled(), true);
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
    assert.match(await result('model-beta').innerText(), /\d+ ms/);
    await result('model-beta').getByText('试跑回执').click();
    assert.match(await result('model-beta').innerText(), /服务端自报 upstream-v1.*SSE 1 个事件.*输入 2 \/ 输出 1/);
    assert.equal(await result('model-alpha').count(), 0);
    const actual = await page.evaluate(() => ({ config: window.__probe.rawConfig(), model: window.__probe.snapshot().model, providerId: window.__probe.snapshot().providerId,
      request: window.__connectionWire.requests.at(-1), ledger: window.__probe.ledger().entries }));
    assert.equal(actual.config, baseline.config); assert.equal(actual.model, baseline.model); assert.equal(actual.providerId, baseline.providerId);
    assert.equal(actual.request.body.model, 'model-beta'); assert.equal(actual.request.body.max_tokens, 1);
    assert.equal(actual.ledger.find(row => row.model === 'model-beta')?.purpose, 'probe');
    assert.ok(actual.ledger.find(row => row.model === 'model-beta')?.cost > 0);
  });
  await check('已有供应商级连接与编程测试入口仍可用，准确指向原默认模型', async () => {
    await page.getByRole('button', { name: '全局高级设置', exact: true }).click();
    const diagnostics = page.getByRole('button', { name: '连接诊断与自动路由', exact: true });
    assert.equal(await diagnostics.getAttribute('aria-expanded'), 'false');
    await diagnostics.click();
    await page.getByRole('button', { name: '测试连接', exact: true }).click(); await confirmTest();
    await page.waitForFunction(() => window.__connectionWire.requests.at(-1)?.body.model === 'model-alpha');
    await page.waitForFunction(() => !document.querySelector('[aria-label="测试连接"]').disabled);
    const checks = page.locator('[aria-label="当前模型验证记录"]');
    assert.match(await checks.innerText(), /连接\s*已通过/);
    assert.match(await checks.innerText(), /已返回正文.*请求上限 1 Token/);
    assert.match(await checks.innerText(), /账单未核对/);
    await page.getByRole('button', { name: '测试编程工具', exact: true }).click(); await confirmTest();
    await page.getByRole('alert', { name: '配置测试未通过', exact: true }).waitFor();
    assert.match(await page.getByRole('alert', { name: '配置测试未通过', exact: true }).innerText(), /未通过编程工具测试/);
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.body.model, 'model-alpha'); assert.ok(request.body.tools.length > 0);
  });
  await check('同一别名返回另一型号时不拼接旧连接结论，工具回执不冒充文件执行', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'tool'; });
    await page.getByRole('button', { name: '测试编程工具', exact: true }).click(); await confirmTest();
    const checks = page.locator('[aria-label="当前模型验证记录"]');
    await checks.getByText(/工具回执.*upstream-v2/).waitFor();
    assert.match(await checks.innerText(), /连接\s*未测试\s*工具参数\s*已通过/);
    assert.match(await checks.innerText(), /请求上限 512 Token.*输入 9 \/ 输出 27/);
    assert.doesNotMatch(await checks.innerText(), /upstream-v1|synthetic-saved-key/);
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
  });
  await check('刷新目录时清除连接和工具结论，不自动重试付费请求', async () => {
    const before = await page.evaluate(() => window.__connectionWire.requests.length);
    await page.locator('.mm-catalog-status .btn').filter({ hasText: '刷新列表' }).click();
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await result('model-beta').count(), 0);
    const checks = await page.locator('[aria-label="当前模型验证记录"]').innerText();
    assert.match(checks, /连接\s*未测试\s*工具参数\s*未测试/);
    assert.equal(await page.getByRole('alert', { name: '配置测试未通过' }).count(), 0);
    assert.equal(await page.evaluate(() => window.__connectionWire.requests.length), before);
  });
  await check('生成专用模型明确未验证；可聊天多模态模型可测试', async () => {
    for (const model of ['gpt-image-1', 'video-model', 'audio-model']) {
      assert.equal(await testButton(model).isDisabled(), true);
      assert.match(await testButton(model).getAttribute('title'), /需要实际生成/);
    }
    assert.equal(await page.getByText('需实际生成验证', { exact: true }).count(), 3);
    await sendTest('native-image-model'); await result('native-image-model').filter({ hasText: '连接正常' }).waitFor();
  });
  await check('目录撤权、限流、空目录和模型下架不推理，不改默认模型，重新获取可恢复', async () => {
    const before = await page.evaluate(() => window.__connectionWire.requests.length);
    const checks = page.locator('[aria-label="当前模型验证记录"]');
    for (const mode of ['403', '401', '429', 'empty', 'removed', '']) {
      await page.evaluate(mode => { window.__connectionWire.catalog = mode; }, mode);
      await page.locator('.mm-catalog-status .btn').filter({ hasText: /刷新列表|重试获取/ }).click();
      const ready = !mode || mode === 'removed';
      await page.locator('.mm-catalog-status [data-phase="' + (ready ? 'ready' : 'error') + '"]').waitFor();
      assert.match(await checks.innerText(), ready ? mode ? /目录\s*未列出/ : /目录\s*已列出/ : /获取失败/);
      assert.match(await checks.innerText(), /请求模型\s*model-alpha/);
      assert.equal(await page.evaluate(() => window.__connectionWire.requests.length), before);
    }
    assert.equal(await page.evaluate(() => window.__probe.rawConfig()), baseline.config);
    await sendTest('native-image-model'); await result('native-image-model').filter({ hasText: '连接正常' }).waitFor();
  });
  await check('当前未保存URL、密钥与请求头生效，草稿变化清除旧结果', async () => {
    await page.locator('#model-base-url').fill('https://draft.example.test/v1');
    assert.equal(await result('native-image-model').count(), 0);
    await page.locator('#model-api-key').fill('synthetic-draft-key');
    await page.getByRole('button', { name: '自定义请求头', exact: true }).click();
    await page.getByRole('textbox', { name: '请求头 1 名称', exact: true }).fill('X-Group');
    await page.getByRole('textbox', { name: '请求头 1 值', exact: true }).fill('synthetic-draft-header');
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.url, 'https://draft.example.test/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer synthetic-draft-key'); assert.equal(request.headers['x-group'], 'synthetic-draft-header');
    assert.equal(await page.evaluate(() => window.__probe.snapshot().model), baseline.model);
  });
  await check('失败就地呈现且详情脱敏；允许手动重试，不连带其他行', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'failure'; });
    await sendTest('model-alpha'); await result('model-alpha').filter({ hasText: '密钥' }).waitFor();
    await result('model-alpha').locator('summary').click();
    assert.doesNotMatch(await result('model-alpha').innerText(), /synthetic-(?:saved|draft)-(?:key|header)/);
    assert.ok(await testButton('model-alpha').isEnabled());
    assert.match(await result('model-beta').innerText(), /连接正常/);
    await page.locator('.mm-model-section').screenshot({ path: path.join(output, 'failure-and-success.png') });
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await sendTest('model-alpha'); await result('model-alpha').filter({ hasText: '连接正常' }).waitFor();
  });
  await check('在途可取消，其他行及旧供应商测试禁用，不阻塞配置编辑', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'pending'; });
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    assert.equal(await testButton('model-alpha').isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '测试连接', exact: true }).isDisabled(), true);
    assert.equal(await page.locator('#model-base-url').isEnabled(), true);
    await page.getByRole('button', { name: '取消测试 model-beta', exact: true }).click(); await result('model-beta').filter({ hasText: '已取消' }).waitFor();
    assert.equal(await testButton('model-alpha').isEnabled(), true);
    assert.ok(await page.evaluate(() => window.__connectionWire.aborted > 0));
  });
  await check('修改配置取消旧请求，迟到返回不能串写新配置', async () => {
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    await page.locator('#model-api-key').fill('synthetic-new-draft-key');
    await page.evaluate(() => window.__connectionWire.release?.());
    assert.equal(await result('model-beta').count(), 0);
    assert.equal(await testButton('model-beta').isEnabled(), true);
  });
  await check('换密钥分组自动停止在途，结果与密钥隔离、网关协议继承', async () => {
    await sendTest('model-alpha'); await result('model-alpha').filter({ hasText: '测试中' }).waitFor();
    await page.getByRole('button', { name: '供应商与多密钥', exact: true }).click();
    await choose('#provider-key-group', '第二密钥组');
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-group-key');
    assert.equal(await result('model-alpha').count(), 0);
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await sendTest('model-alpha'); await result('model-alpha').filter({ hasText: '连接正常' }).waitFor();
    const request = await page.evaluate(() => window.__connectionWire.requests.at(-1));
    assert.equal(request.url, 'https://draft.example.test/v1/chat/completions'); assert.equal(request.body.model, 'model-alpha');
    assert.equal(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_api_key', { providerId: 'oneapi-probe-station' })), 'synthetic-new-draft-key');
    assert.equal(request.headers.authorization, 'Bearer synthetic-group-key'); assert.equal(request.body.max_tokens, 1);
  });
  await check('清空密钥不能发送，离开设置取消请求且重新打开没有旧结果', async () => {
    await page.locator('#model-api-key').fill(''); assert.equal(await testButton('model-alpha').isDisabled(), true);
    await page.locator('#model-api-key').fill('synthetic-group-key');
    await page.evaluate(() => { window.__connectionWire.mode = 'pending'; });
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '测试中' }).waitFor();
    const before = await page.evaluate(() => window.__connectionWire.aborted);
    await page.getByRole('button', { name: '离开模型设置', exact: true }).click();
    await page.waitForFunction(before => window.__connectionWire.aborted > before, before);
    await page.getByRole('button', { name: '返回模型设置', exact: true }).click(); await testButton('model-beta').waitFor();
    assert.equal(await result('model-beta').count(), 0);
  });
  await check('桌面双主题及110%页面缩放无横向溢出、按钮可见', async () => {
    await page.evaluate(() => { window.__connectionWire.mode = 'success'; });
    await sendTest('model-beta'); await result('model-beta').filter({ hasText: '连接正常' }).waitFor();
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
