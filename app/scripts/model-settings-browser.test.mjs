import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { checkReconnectUi } from './reconnect-ui-browser-checks.mjs';
import { checkWorkbenchUi } from './workbench-ui-browser-checks.mjs';
import { checkSettingsRefinement } from './settings-refinement-browser-checks.mjs';
import { checkSettingsDensity } from './settings-density-browser-checks.mjs';
import { checkAppearance } from './appearance-browser-checks.mjs';
import { checkNextUiMaterial } from './next-ui-material-browser-checks.mjs';
import { checkRefinedUi } from './refined-ui-browser-checks.mjs';
import { checkTypography } from './typography-browser-checks.mjs';
import { checkLiveActivity } from './live-activity-browser-checks.mjs';
import { checkUiClarity } from './ui-clarity-browser-checks.mjs';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_MODEL_SETTINGS_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'model-settings-20261105', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell、设置与模型组件；合成目录、凭据、持久化和计费回执；不访问真实模型或个人配置', checks: [], errors: [], external: [] };
const relayOnly = process.argv.includes('--relay-controls-only');
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
const choose = async (id, name) => {
  const trigger = page.locator(id); await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await trigger.click();
  const option = page.getByRole('option', { name, exact: true }); await option.waitFor({ state: 'visible' });
  const bounds = await option.boundingBox(); assert.ok(bounds); await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [tailwindcss(), react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/model-settings-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/model-settings-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-settings.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  if (relayOnly) await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    window.__relayRequests = [];
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      if (url !== 'https://relay.example.test/v1/chat/completions') return fetch(url, options);
      window.__relayRequests.push(JSON.parse(options.body));
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    };
  });
  await context.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__catalogWire = { mode: 'success', calls: [], resolve: null, reject: null };
    window.__modelCredentials = new Map([['oneapi-fixture', 'synthetic-model-key'], ['oneapi-fixture-group', 'synthetic-group-key']]);
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'plugin:event|emit_to' && args.target?.kind === 'AnyLabel'
        && args.target.label === 'companion' && args.event === 'companion:state') {
        const allowed = ['name', 'phase', 'motion', 'theme', 'character', 'accessory', 'growth', 'reaction'];
        if (!args.payload || Object.keys(args.payload).some(key => !allowed.includes(key))) throw Error('精灵夹具拒绝非显示数据');
        return null;
      }
      if (command === 'plugin:dialog|open' && args.options?.directory) return 'D:/fixture/interaction-project';
      if (command === 'get_api_key') return window.__modelCredentials.get(args.providerId) ?? '';
      if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: window.__modelCredentials.has(id) }));
      if (command === 'set_api_key') { if (!String(args.apiKey).startsWith('synthetic-')) throw Error('禁止非合成密钥'); window.__modelCredentials.set(args.providerId, args.apiKey); return null; }
      if (command === 'model_trace_policy') return { mode: 'off', retentionDays: 30 };
      if (command === 'model_trace_status') return {
        mode: 'off', retentionDays: 30, directory: 'D:/fixture/model-trace',
        fileCount: 0, totalBytes: 0, maxTotalBytes: 128 * 1024 * 1024, maxFiles: 4000,
      };
      if (command === 'discover_model_catalog') {
        if (!String(args.apiKey).startsWith('synthetic-') || !/^https?:\/\/(?:relay|next)\.example\.test\/v1$/.test(args.baseUrl)) throw Error('禁止非合成目录');
        const wire = window.__catalogWire; wire.calls.push({ ...args });
        if (wire.mode === 'pending') return new Promise((resolve, reject) => { wire.resolve = resolve; wire.reject = reject; });
        if (wire.mode === 'failure') throw Error('CATALOG_HTTP_401: ' + args.apiKey);
        if (wire.mode === 'empty') return [];
        return [{ id: 'fixture-chat', capabilities: { outputType: 'text', vision: true } },
        { id: 'gpt-image-1', capabilities: { outputType: 'image' } }, { id: 'video-alias', capabilities: { outputType: 'video' } }, { id: 'voice-alias', capabilities: { outputType: 'audio-speech' } },
        { id: 'native-image-alias', capabilities: { outputTypes: ['text', 'image'], tools: true } }];
      }
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/model-settings-preview'); await page.waitForFunction(() => Boolean(window.__models));
  if (relayOnly) {
    const panel = page.locator('.model-dropdown');
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    const closeSettings = () => settings.getByRole('button', { name: '关闭窗口', exact: true }).click();
    const openPanel = () => page.locator('.sel-model').click();
    const save = async () => {
      await settings.getByRole('button', { name: '保存配置', exact: true }).click();
      await page.waitForFunction(() => window.__models.snapshot().toast?.includes('已保存'));
      await page.evaluate(() => window.__models.flush());
    };
    await check('从模型菜单改中转站名称，基础设置可见，保存后原分组沿用名称', async () => {
      await openPanel();
      await panel.getByRole('button', { name: '修改中转站名称', exact: true }).click();
      const name = settings.getByRole('textbox', { name: '中转站名称', exact: true });
      await name.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'provider-display-name');
      assert.equal(await name.inputValue(), '合成中转站');
      assert.equal(await settings.getByRole('button', { name: '展开高级配置', exact: true }).count(), 0);
      await name.fill('工作中转站');
      await save();
      await closeSettings();
      await openPanel();
      await panel.getByRole('button', { name: '选择供应商：工作中转站', exact: true }).waitFor();
      assert.match(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture-group').displayName), /^工作中转站/);
      assert.equal(await page.evaluate(() => window.__models.snapshot().providerId), 'oneapi-fixture');
      assert.equal(await page.evaluate(() => window.__modelCredentials.get('oneapi-fixture-group')), 'synthetic-group-key');
    });
    await check('未知别名可直接配置思考，保存后所选档位进入流式请求', async () => {
      assert.equal(await panel.getByRole('button', { name: '超高思考', exact: true }).count(), 0);
      await panel.getByRole('button', { name: '配置思考', exact: true }).click();
      const profile = settings.getByRole('combobox', { name: '思考档位协议', exact: true });
      await profile.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'capability-reasoning');
      assert.equal(await settings.getByRole('combobox', { name: '思考设置模型', exact: true }).innerText(), 'fixture-chat');
      const label = 'OpenAI 低 / 中 / 高 / 超高（可关闭）';
      await profile.press('Enter');
      await page.getByRole('option', { name: label, exact: true }).click();
      assert.equal(await profile.innerText(), label);
      await save();
      assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture')
        .modelCapabilities?.['fixture-chat']?.reasoning), 'openai-xhigh');
      await closeSettings();
      await openPanel();
      await panel.getByRole('button', { name: '超高思考', exact: true }).click();
      assert.equal(await panel.getByRole('button', { name: '超高思考', exact: true }).getAttribute('aria-pressed'), 'true');
      await page.screenshot({ path: path.join(output, 'relay-reasoning-levels.png') });
      assert.equal(await page.evaluate(async () => (await window.__models.sendFixture()).text), 'OK');
      assert.deepEqual(await page.evaluate(() => window.__relayRequests.map(({ model, reasoning_effort }) => [model, reasoning_effort])),
        [['fixture-chat', 'xhigh']]);
      await panel.getByRole('switch', { name: '思考开关', exact: true }).click();
      await page.evaluate(() => window.__models.sendFixture());
      assert.equal(await page.evaluate(() => window.__relayRequests.at(-1).reasoning_effort), 'none');
    });
  } else {
  if (!process.argv.includes('--refined-only')) {
  await check('旧入口统一打开设置模型分类；顶部无独立模型中心', async () => {
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { modalModels: true } }));
    await page.locator('#model-api-key').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 1);
    assert.equal(await page.getByRole('tab', { name: '模型', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.getByRole('button', { name: '打开模型中心', exact: true }).count(), 0);
    assert.equal(await page.locator('[aria-label="密钥或配置"]').count(), 0);
    assert.equal(await page.getByRole('button', { name: '识别并连接', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.__models.snapshot().modalModels), false);
  });
  await check('打开配置自动获取目录，不自动测试、保存或修改已选模型', async () => {
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await page.locator('.mm-catalog-status [role="status"]').innerText(), '已获取 5 个模型');
    assert.equal(await page.evaluate(() => window.__catalogWire.calls.length), 1);
    assert.equal(await page.locator('#output-model').count(), 0);
    assert.equal(await page.locator('.mm-diagnostics').count(), 0);
    assert.equal(await page.locator('#provider-key-group').count(), 0);
    assert.equal(await page.locator('.mm-adv-toggle').count(), 0);
    assert.equal(await page.locator('.mm-manual-model').getAttribute('open'), null);
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 4);
    assert.equal(await page.evaluate(() => window.__modelCredentials.get('oneapi-fixture')), 'synthetic-model-key');
    assert.equal(await page.evaluate(() => window.__models.ledger().entries.length), 0);
    await page.locator('#model-api-key').scrollIntoViewIfNeeded();
    await page.getByRole('dialog').screenshot({ path: path.join(output, 'simple-auto-catalog.png') });
  });
  await check('分组和自动路由仅随全局高级功能显示，不改变已有连接', async () => {
    const before = await page.evaluate(() => JSON.stringify(window.__models.config.getProviderOverride('oneapi-fixture')));
    await page.getByRole('switch', { name: '高级功能', exact: true }).click();
    assert.equal(await page.locator('#provider-key-group').count(), 0);
    await page.locator('.mm-adv-toggle').click();
    assert.equal(await page.locator('#provider-key-group').isVisible(), false);
    await page.getByText('供应商与多密钥', { exact: true }).click();
    assert.equal(await page.locator('#provider-key-group').isVisible(), true);
    assert.equal(await page.locator('.mm-diagnostics').getAttribute('open'), null);
    await page.locator('.mm-adv-toggle').click();
    await page.getByRole('switch', { name: '高级功能', exact: true }).click();
    assert.equal(await page.locator('#provider-key-group').count(), 0);
    assert.equal(await page.locator('.mm-diagnostics').count(), 0);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__models.config.getProviderOverride('oneapi-fixture'))), before);
    await page.getByRole('switch', { name: '高级功能', exact: true }).click();
  });
  await check('模型支持就地搜索，能力标记保留，手动添加按需展开', async () => {
    await page.getByRole('searchbox', { name: '搜索模型', exact: true }).fill('native');
    assert.equal(await page.locator('.mm-model-choice').count(), 1);
    assert.match(await page.locator('.mm-model-choice').innerText(), /文本.*画图/s);
    await page.getByRole('searchbox', { name: '搜索模型', exact: true }).fill('');
    await page.locator('.mm-manual-model > summary').click();
    assert.equal(await page.locator('#custom-model-input').isVisible(), true);
    await page.locator('.mm-manual-model > summary').click();
  });
  await check('无协议地址安全补全；远程HTTP确认前不发请求，确认后可保存', async () => {
    await page.locator('#model-base-url').fill('relay.example.test/v1/chat/completions');
    await page.locator('#model-api-key').click();
    assert.equal(await page.locator('#model-base-url').inputValue(), 'https://relay.example.test/v1');
    await page.locator('#model-base-url').fill('http://relay.example.test/v1');
    await page.locator('#model-api-key').click();
    const calls = await page.evaluate(() => window.__catalogWire.calls.length);
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    assert.equal(await page.locator('#model-base-url').getAttribute('aria-invalid'), 'true');
    assert.match(await page.locator('#model-base-url-feedback').innerText(), /HTTP 明文连接/);
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => window.__catalogWire.calls.length), calls);
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture').baseUrl), 'https://relay.example.test/v1');
    await page.getByRole('checkbox', { name: '允许 HTTP 明文连接（密钥未加密）', exact: true }).check();
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await page.evaluate(() => window.__catalogWire.calls.at(-1).insecureHttpOrigin), 'http://relay.example.test');
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').baseUrl === 'http://relay.example.test/v1');
    assert.equal(await page.evaluate(() => window.__models.config.getEffectiveEndpoint('oneapi-fixture')), 'http://relay.example.test/v1/chat/completions');
    assert.ok(await page.evaluate(() => window.__models.endpoints().some(endpoint => endpoint.baseUrl.startsWith('http://') && endpoint.insecureHttpOrigin === 'http://relay.example.test')));
    await page.getByRole('dialog').screenshot({ path: path.join(output, 'confirmed-http.png') });
    await page.locator('#model-base-url').fill('http://next.example.test/v1');
    assert.equal(await page.getByRole('checkbox', { name: '允许 HTTP 明文连接（密钥未加密）', exact: true }).isChecked(), false);
    await page.locator('#model-base-url').fill('https://relay.example.test/v1');
    await page.locator('#model-api-key').click();
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').baseUrl === 'https://relay.example.test/v1');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
  });
  await check('目录请求期间可编辑，防抖且迟到返回不能串写新密钥', async () => {
    await page.evaluate(() => { window.__catalogWire.mode = 'pending'; });
    await page.locator('#model-api-key').fill('synthetic-pending-key');
    await page.locator('.mm-catalog-status [data-phase="loading"]').waitFor();
    assert.equal(await page.locator('#model-api-key').isEnabled(), true);
    assert.equal(await page.locator('#model-base-url').isEnabled(), true);
    await page.evaluate(() => { window.__catalogWire.obsoleteResolve = window.__catalogWire.resolve; window.__catalogWire.mode = 'success'; });
    const calls = await page.evaluate(() => window.__catalogWire.calls.length);
    await page.locator('#model-api-key').fill('synthetic-intermediate-key');
    await page.locator('#model-api-key').fill('synthetic-next-key');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await page.evaluate(() => window.__catalogWire.calls.length), calls + 1);
    await page.evaluate(() => window.__catalogWire.obsoleteResolve([{ id: 'obsolete-model', capabilities: {} }]));
    assert.equal(await page.getByText('obsolete-model', { exact: true }).count(), 0);
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 4);
  });
  await check('目录失败可见且脱敏，不无限重试，点击重试恢复', async () => {
    await page.evaluate(() => { window.__catalogWire.mode = 'failure'; });
    await page.locator('#model-api-key').fill('synthetic-failure-key');
    await page.locator('.mm-catalog-status [data-phase="error"]').waitFor();
    const failure = page.getByRole('alert', { name: '配置测试未通过', exact: true });
    await failure.getByText('查看详情', { exact: true }).click();
    assert.doesNotMatch(await failure.innerText(), /synthetic-failure-key/);
    await failure.getByRole('button', { name: '检查密钥', exact: true }).click();
    assert.equal(await page.locator('#model-api-key').evaluate(element => element === document.activeElement), true);
    const calls = await page.evaluate(() => window.__catalogWire.calls.length);
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => window.__catalogWire.calls.length), calls);
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 4);
    await page.evaluate(() => { window.__catalogWire.mode = 'success'; });
    await page.locator('.mm-catalog-status button').click();
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await failure.count(), 0);
    await page.locator('#model-api-key').fill('synthetic-model-key');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
  });
  await check('空目录能定位手动添加且保留原模型，连接协议与命名可按需修改', async () => {
    await page.evaluate(() => { window.__catalogWire.mode = 'empty'; });
    await page.locator('#model-api-key').fill('synthetic-empty-key');
    await page.locator('.mm-catalog-status [data-phase="error"]').waitFor();
    await page.getByRole('alert', { name: '配置测试未通过', exact: true }).getByRole('button', { name: '手动添加模型', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === 'custom-model-input');
    await page.locator('#custom-model-input').fill('fixture-added');
    await page.getByRole('button', { name: '添加自定义模型名', exact: true }).click();
    await page.getByRole('checkbox', { name: 'fixture-added', exact: true }).uncheck();
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 4);
    await page.evaluate(() => { window.__catalogWire.mode = 'success'; });
    await page.locator('#model-api-key').fill('synthetic-model-key');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    await page.locator('.mm-manual-model > summary').click();
    await page.locator('.mm-connection-options > summary').click();
    await choose('#model-protocol', 'OpenAI Responses（/v1/responses）');
    assert.match(await page.locator('[aria-label="实际请求地址"]').innerText(), /\/responses$/);
    await choose('#model-protocol', 'OpenAI Chat Completions');
    await page.locator('.mm-connection-options > summary').click();
    await page.locator('.mm-adv-toggle').click();
    await page.getByText('供应商与多密钥', { exact: true }).click();
    await page.locator('#provider-display-name').fill('合成新名称');
    await page.locator('#provider-display-name').fill('合成中转站');
    await page.locator('.mm-adv-toggle').click();
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
  });
  await check('原生多模态模型只配置同一连接，默认不展示独立端点表单', async () => {
    assert.equal(await page.locator('#output-model').count(), 0);
    assert.equal(await page.locator('.model-legacy-endpoints').count(), 0);
    assert.equal(await page.locator('#model-protocol').isVisible(), false);
    await page.locator('.mm-adv-toggle').click();
    await page.getByText('模型能力与协议', { exact: true }).click();
    await choose('#output-model', 'native-image-alias · 文本 / 画图');
    assert.equal(await page.locator('[aria-label="模型输出能力"]').innerText(), '文本 / 画图');
    assert.equal(await page.locator('#model-generation-shape').count(), 0);
    assert.equal(await page.locator('#model-protocol').count(), 1);
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__models.endpoints().some(endpoint => endpoint.models.includes('native-image-alias') && endpoint.enabled));
    const native = await page.evaluate(() => window.__models.endpoints().find(endpoint => endpoint.models.includes('native-image-alias')));
    assert.equal(native.providerId, 'oneapi-fixture'); assert.equal(native.shape, 'openai-chat-image');
    assert.equal(native.managedByModel, true);
    await page.locator('.mm-adv-toggle').click();
    await page.getByRole('dialog').screenshot({ path: path.join(output, 'native-model-normal.png') });
  });
  await check('专用画图模型默认自动适配，协议覆盖只在高级配置', async () => {
    assert.equal(await page.locator('#model-generation-shape').count(), 0);
    await page.locator('.mm-adv-toggle').click();
    await page.getByText('模型能力与协议', { exact: true }).click();
    await choose('#output-model', 'gpt-image-1 · 画图');
    assert.equal(await page.locator('#model-generation-shape').isVisible(), false);
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__models.endpoints().some(endpoint => endpoint.models.includes('gpt-image-1') && endpoint.enabled)
      || window.__models.snapshot().toast.startsWith('保存失败'));
    assert.ok(await page.evaluate(() => window.__models.endpoints().some(endpoint => endpoint.models.includes('gpt-image-1') && endpoint.enabled)), await page.evaluate(() => window.__models.snapshot().toast));
    const saved = await page.evaluate(() => window.__models.endpoints().find(endpoint => endpoint.models.includes('gpt-image-1')));
    assert.equal(saved.providerId, 'oneapi-fixture'); assert.equal(saved.shape, 'openai-images');
    await page.getByText('专用生成模型的协议覆盖（高级，可选）', { exact: true }).click();
    assert.match(await page.locator('#model-generation-shape').innerText(), /OpenAI Images/);
    assert.ok((await page.locator('[aria-label="模型生成请求地址"]').innerText()).includes('/images/generations'));
  });
  await check('高级可多选修正能力并恢复目录识别，不另存生成端点', async () => {
    await choose('#output-model', 'native-image-alias · 文本 / 画图');
    const capabilities = page.locator('.model-output-capabilities');
    assert.equal(await capabilities.getByRole('checkbox', { name: '文本', exact: true }).isChecked(), true);
    assert.equal(await capabilities.getByRole('checkbox', { name: '画图', exact: true }).isChecked(), true);
    await capabilities.getByRole('checkbox', { name: '音频 · 语音', exact: true }).check();
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__models.endpoints().some(endpoint => endpoint.models.includes('native-image-alias') && endpoint.shape === 'openai-chat-audio'));
    await capabilities.getByRole('button', { name: '恢复自动识别', exact: true }).click();
    assert.equal(await page.locator('[aria-label="模型输出能力"]').innerText(), '文本 / 画图');
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => !window.__models.endpoints().some(endpoint => endpoint.models.includes('native-image-alias') && endpoint.kind === 'audio-speech'));
    await choose('#output-model', 'gpt-image-1 · 画图');
    await page.getByText('专用生成模型的协议覆盖（高级，可选）', { exact: true }).click();
  });
  await check('多个模型价格独立保存，已配置下拉能返回查看', async () => {
    await page.getByText('计费与倍率', { exact: true }).click();
    await choose('#pricing-model', 'gpt-image-1');
    await page.locator('#pricing-media-amount').fill('0.3'); await page.locator('#pricing-multiplier').fill('2');
    await page.getByRole('button', { name: '保存此模型价格', exact: true }).click();
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').pricing?.['gpt-image-1']?.media?.amount === 0.3);
    await choose('#pricing-model', 'fixture-chat · 已配置价格');
    assert.equal(await page.locator('#pricing-inputPerMillion').inputValue(), '2');
    await page.locator('#pricing-inputPerMillion').fill('4'); await page.getByRole('button', { name: '保存此模型价格', exact: true }).click();
    await page.waitForFunction(() => window.__models.config.getProviderOverride('oneapi-fixture').pricing?.['fixture-chat']?.inputPerMillion === 4);
    await choose('#saved-pricing-model', 'gpt-image-1');
    assert.equal(await page.locator('#pricing-media-amount').inputValue(), '0.3'); assert.equal(await page.locator('#pricing-multiplier').inputValue(), '2');
    assert.equal(await page.evaluate(() => window.__models.config.getProviderOverride('oneapi-fixture-group').pricing['gpt-image-1'].media.amount), 1);
    await page.locator('[aria-label="模型价格与倍率"]').screenshot({ path: path.join(output, 'multi-model-pricing.png') });
  });
  await check('未保存协议切分类会确认，拒绝后不丢草稿', async () => {
    await page.locator('#model-generation-url').fill('https://generation.example.test/v1');
    page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('tab', { name: '用量', exact: true }).click();
    assert.equal(await page.locator('#model-generation-url').inputValue(), 'https://generation.example.test/v1');
    page.once('dialog', dialog => dialog.accept()); await page.getByRole('tab', { name: '用量', exact: true }).click();
    await page.locator('.usage-overview').waitFor();
  });
  await check('媒体费用进入总用量，美元独立展示且无Token污染', async () => {
    await page.evaluate(() => {
      window.__models.account({ providerId: 'oneapi-fixture', model: 'gpt-image-1', outcome: 'success', estimate: 0.6, currency: 'CNY' });
      window.__models.account({ providerId: 'oneapi-fixture', model: 'gpt-image-1', outcome: 'success', estimate: 0.2, currency: 'USD' });
    });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    assert.match(await page.locator('.usage-metrics').innerText(), /0.6000/); assert.match(await page.locator('.usage-metrics').innerText(), /USD 0.2000/);
    assert.equal(await page.evaluate(() => window.__models.ledger().entries.reduce((sum, entry) => sum + entry.inputTokens + entry.outputTokens, 0)), 0);
    await page.getByRole('dialog').screenshot({ path: path.join(output, 'generation-usage.png') });
  });
  await check('重新打开保留配置，桌面窗口与主题无横向溢出', async () => {
    await page.getByRole('tab', { name: '模型', exact: true }).click(); await page.locator('#model-api-key').waitFor();
    await page.locator('.mm-adv-toggle').click();
    await page.getByText('计费与倍率', { exact: true }).click();
    await choose('#saved-pricing-model', 'gpt-image-1');
    assert.equal(await page.locator('#pricing-media-amount').inputValue(), '0.3');
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', 1], [1280, 800, 'light', 1.1]]) {
      await page.setViewportSize({ width, height }); await page.evaluate(({ theme, zoom }) => { window.__models.dispatch({ type: 'SET', payload: { themeMode: theme } }); document.body.style.zoom = String(zoom); }, { theme, zoom });
      await page.waitForFunction(theme => document.querySelector('#app')?.getAttribute('data-theme') === theme, theme);
      const dialog = page.getByRole('dialog'); assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
      await dialog.screenshot({ path: path.join(output, 'desktop-' + width + '-' + theme + '.png') });
    }
  });
  await check('设置内多密钥分组保留独立模型与倍率，目录准确使用当前组', async () => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => { document.body.style.zoom = '1'; });
    await page.getByText('供应商与多密钥', { exact: true }).click();
    await choose('#provider-key-group', '第二密钥组');
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-group-key');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#model-base-url').getAttribute('readonly'), '');
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 1);
    const call = await page.evaluate(() => window.__catalogWire.calls.at(-1));
    assert.equal(call.providerId, 'oneapi-fixture-group'); assert.equal(call.apiKey, 'synthetic-group-key');
    await page.locator('.mm-adv-toggle').click();
    await page.getByText('计费与倍率', { exact: true }).click();
    assert.equal(await page.locator('#pricing-multiplier').inputValue(), '3');
    await page.getByText('供应商与多密钥', { exact: true }).click();
    await page.locator('.mm-key-group-options > summary').click();
    await page.getByRole('textbox', { name: '分组名称', exact: true }).fill('合成草稿组');
    page.once('dialog', dialog => dialog.dismiss()); await choose('#provider-key-group', '默认分组');
    assert.equal(await page.locator('#provider-key-group-name').inputValue(), '合成草稿组');
    page.once('dialog', dialog => dialog.accept()); await choose('#provider-key-group', '默认分组');
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-model-key');
    await page.locator('.mm-catalog-status [data-phase="ready"]').waitFor();
    assert.equal(await page.locator('[aria-label="模型列表"] input:checked').count(), 4);
    await page.locator('.mm-adv-toggle').click();
    assert.equal(await page.locator('.mm-key-group-options').getAttribute('open'), null);
  });
  await check('自动目录刷新不冒充用户修改，离开设置无需未保存确认', async () => {
    let confirmations = 0;
    const handler = async dialog => { confirmations += 1; await dialog.dismiss(); };
    page.on('dialog', handler);
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    assert.equal(await page.getByRole('tab', { name: '通用', exact: true }).getAttribute('aria-selected'), 'true');
    page.off('dialog', handler); assert.equal(confirmations, 0);
  });
  await check('主工作区区分标题正文与元信息，移除重复阶段说明', async () => {
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    const markdown = page.locator('.response-markdown').last();
    await markdown.waitFor();
    const hierarchy = await markdown.evaluate(element => {
      const weight = target => Number(getComputedStyle(target).fontWeight);
      return { body: weight(element), heading: weight(element.querySelector('h2')), strong: weight(element.querySelector('strong')) };
    });
    assert.ok(hierarchy.heading > hierarchy.body);
    assert.ok(hierarchy.strong > hierarchy.body);
    assert.equal(await page.getByText('分析 · 执行 · 回复', { exact: true }).count(), 0);
    assert.equal(await page.locator('.task-result-heading .content-source-label').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
    await page.screenshot({ path: path.join(output, 'workspace-hierarchy.png') });
  });
  if (!process.argv.includes('--model-clarity')) {
    await checkReconnectUi({ page, check, output });
    await checkUiClarity({ page, check, output });
    await checkLiveActivity({ page, check, output });
    await checkWorkbenchUi({ page, check, output });
    await checkSettingsRefinement({ page, check, output, choose });
    await checkSettingsDensity({ page, check, output, choose });
  }
  await checkAppearance({ page, check, output, choose });
  await checkTypography({ page, check, output });
  await checkNextUiMaterial({ page, check, output });
  }
  await checkRefinedUi({ page, check, output });
  }
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.unknownIpc = await page.evaluate(() => window.__interactionBackend.unknown); assert.deepEqual(report.unknownIpc, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png') }); throw error; }
finally { if (page) await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage().catch(() => [])));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }, null, 2)); }
