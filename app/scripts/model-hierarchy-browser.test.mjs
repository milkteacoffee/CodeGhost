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
const output = path.join(environment.repositoryRoot, '.dgb-local/workspace-profiles-20261209/models');
await mkdir(output, { recursive: true });
const report = { status: 'partial', checks: [], errors: [], external: [], scope: '真实Chrome、双端生产组件与共享配置API；合成凭据和KV，无真实Provider和宿主进程' };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null } });
  server.middlewares.use('/model-hierarchy', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(await server.transformIndexHtml('/model-hierarchy',
      '<!doctype html><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/model-hierarchy.browser.tsx"></script>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    const keys = new Map([['oneapi-ui-fixture', 'synthetic-ui-key'], ['oneapi-ui-other', 'synthetic-other-key']]);
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return keys.get(args.providerId) || '';
      if (command === 'set_api_key') { keys.set(args.providerId, args.apiKey); return; }
      if (command === 'delete_api_key') {
        if (window.__hierarchy?.failDelete) throw new Error('合成凭据删除失败');
        keys.delete(args.providerId); return;
      }
      if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: keys.has(id) }));
      if (command === 'discover_model_catalog') return [{ id: 'fixture-chat' }, { id: 'fixture-vision', capabilities: { vision: true, contextTokens: 1000000 } }];
      if (command.startsWith('persistent_kv_') && ['set', 'compare_exchange', 'compare_exchange_guarded'].some(end => command.endsWith('_' + end)) && window.__hierarchy?.failSave) {
        throw new Error('合成持久化失败');
      }
      return original(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    window.fetch = async () => { window.__hierarchy.network++; throw new Error('禁止真实模型网络'); };
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/model-hierarchy', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.locator('#model-api-key').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-ui-key');
  const providers = () => page.getByRole('navigation', { name: '模型供应商列表', exact: true });
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const choose = async (trigger, name) => {
    await trigger.click(); await page.getByRole('option', { name, exact: true }).click();
  };
  const inspect = async (theme, suffix) => {
    await page.locator('#app').evaluate((element, value) => { element.dataset.theme = value; }, theme);
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 960 });
      const overflow = await page.locator('#app').evaluate(element => element.scrollWidth > element.clientWidth + 2);
      assert.equal(overflow, false);
      await page.screenshot({ path: path.join(output, `${suffix}-${theme}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
  };
  await check('PC供应商列表与连接详情分栏，提示词增强默认收起，状态不伪称连接通过', async () => {
    const left = await providers().boundingBox(); const right = await page.locator('.mm-provider-content').boundingBox();
    assert.ok(left.x + left.width < right.x);
    assert.ok(left.width >= 180 && left.width <= 280);
    assert.equal(await dialog('提示词增强').count(), 0);
    await page.locator('.mm-connection-toolbar').getByRole('button', { name: '提示词增强', exact: true }).click();
    await dialog('提示词增强').waitFor();
    await page.getByRole('button', { name: '关闭提示词增强', exact: true }).click();
    await dialog('提示词增强').waitFor({ state: 'hidden' });
    assert.equal(await providers().getByRole('img', { name: '已配置，尚未验证连接', exact: true }).count(), 2);
    await page.evaluate(() => window.__hierarchy.succeedEndpoint('oneapi-ui-fixture', 80));
    await providers().getByRole('img', { name: '最近连接成功', exact: true }).waitFor();
    await page.evaluate(() => window.__hierarchy.failEndpoint('oneapi-ui-fixture', { kind: 'network', code: 503 }));
    await providers().getByRole('img', { name: '最近请求失败', exact: true }).waitFor();
    await page.evaluate(() => window.__hierarchy.succeedEndpoint('oneapi-ui-fixture', 90));
    assert.equal(await page.getByText('删除此中转站', { exact: true }).count(), 0);
    await inspect('dark', 'pc-models'); await inspect('light', 'pc-models');
  });
  await check('添加模型独立弹窗：取消不改配置，重复与非法预算拒绝，重置后保存能力', async () => {
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    const modal = dialog('添加模型'); await modal.waitFor();
    assert.equal(await modal.getByRole('button', { name: '高级配置', exact: true }).getAttribute('aria-expanded'), 'false');
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('discarded');
    await page.keyboard.press('Escape'); assert.equal(await modal.count(), 0);
    assert.equal(await page.evaluate(() => window.__hierarchy.operations.includes('outer-close')), false);
    assert.equal(await page.evaluate(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').models.includes('discarded')), false);
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    await modal.getByRole('button', { name: '保存', exact: true }).click();
    await modal.getByRole('alert').filter({ hasText: '有效的模型 ID' }).waitFor();
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('fixture-chat');
    await modal.getByRole('button', { name: '保存', exact: true }).click(); await modal.getByRole('alert').filter({ hasText: '已存在' }).waitFor();
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('fixture-new');
    await modal.getByRole('textbox', { name: '上下文窗口', exact: true }).fill('1000');
    await modal.getByRole('textbox', { name: '最大输出 Token', exact: true }).fill('1001');
    await modal.getByRole('button', { name: '保存', exact: true }).click(); await modal.getByRole('alert').filter({ hasText: '不能大于' }).waitFor();
    await modal.getByRole('textbox', { name: '上下文窗口', exact: true }).fill('broken');
    await modal.getByRole('button', { name: '保存', exact: true }).click(); await modal.getByRole('alert').filter({ hasText: '上下文窗口请输入' }).waitFor();
    await modal.getByRole('button', { name: '重置表单', exact: true }).click();
    assert.equal(await modal.getByRole('textbox', { name: '模型 ID', exact: true }).inputValue(), '');
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('fixture-new');
    await modal.getByRole('textbox', { name: '上下文窗口', exact: true }).fill('1M');
    await modal.getByRole('textbox', { name: '最大输出 Token', exact: true }).fill('8K');
    await modal.getByRole('button', { name: '高级配置', exact: true }).click();
    await modal.getByRole('checkbox', { name: '图片', exact: true }).check();
    await modal.getByRole('checkbox', { name: '图片', exact: true }).uncheck();
    await choose(modal.getByRole('combobox', { name: '自定义模型输出类型', exact: true }), '文本');
    await choose(modal.getByRole('combobox', { name: '思考档位协议', exact: true }), '自动识别');
    await modal.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').modelCapabilities?.['fixture-new']?.maxOutputTokens === 8000);
  });
  await check('编辑模型基础与高级分层，重置恢复打开值，关闭完成保存', async () => {
    await page.getByRole('button', { name: '编辑 fixture-new 的能力', exact: true }).click();
    const modal = dialog('fixture-new'); await modal.waitFor();
    assert.equal(await modal.getByRole('button', { name: '高级配置', exact: true }).getAttribute('aria-expanded'), 'false');
    await modal.getByRole('spinbutton', { name: '单次输出上限', exact: true }).fill('4000');
    await modal.getByRole('spinbutton', { name: '单次输出上限', exact: true }).fill('');
    await modal.getByRole('button', { name: '重置表单', exact: true }).click();
    assert.equal(await modal.getByRole('spinbutton', { name: '单次输出上限', exact: true }).inputValue(), '8000');
    await modal.getByRole('textbox', { name: 'fixture-new 上下文窗口', exact: true }).fill('256000');
    await modal.getByRole('button', { name: '高级配置', exact: true }).click();
    await modal.getByRole('button', { name: '思考预算（可选）', exact: true }).click();
    await modal.getByRole('spinbutton', { name: 'Claude 扩展思考预算', exact: true }).fill('2048');
    await modal.getByRole('spinbutton', { name: 'Claude 扩展思考预算', exact: true }).fill('');
    await inspect('dark', 'edit-model');
    await modal.getByRole('button', { name: '保存并关闭', exact: true }).click(); await modal.waitFor({ state: 'hidden' });
  });
  await check('新增供应商使用独立选择层，取消不落盘；官方和本地分组可切回', async () => {
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').waitFor(); await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__hierarchy.operations.includes('outer-close')), false);
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: '自定义供应商', exact: true }).click();
    await dialog('添加供应商').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '确认删除', exact: true }).click();
    await dialog('删除供应商配置').waitFor({ state: 'hidden' });
    const tabs = page.getByRole('group', { name: '模型运行位置', exact: true });
    await tabs.getByRole('button', { name: '官方渠道', exact: true }).click();
    await providers().getByRole('button', { name: /OpenAI/ }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: '添加供应商', exact: true }).count(), 0);
    await tabs.getByRole('button', { name: '本地直连', exact: true }).click();
    await providers().getByRole('button', { name: /Ollama/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: '添加供应商', exact: true }).count(), 0);
    await tabs.getByRole('button', { name: '第三方供应商', exact: true }).click();
    await providers().getByRole('button', { name: /界面合成站/ }).click();
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-ui-key');
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: 'OpenAI', exact: true }).click();
    await providers().getByRole('button', { name: /OpenAI/ }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: '添加供应商', exact: true }).count(), 0);
    await tabs.getByRole('button', { name: '第三方供应商', exact: true }).click();
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: 'Ollama', exact: true }).click();
    await tabs.getByRole('button', { name: '第三方供应商', exact: true }).click();
    await providers().getByRole('button', { name: /界面合成站/ }).click();
  });
  await check('持久化失败阻止供应商切换，重试保留原草稿及默认选择', async () => {
    await page.evaluate(() => { window.__hierarchy.failSave = true; });
    await page.locator('#model-base-url').fill('https://changed.invalid/v1');
    await providers().getByRole('button', { name: /另一合成站/ }).click();
    await page.getByRole('button', { name: '重试保存', exact: true }).waitFor();
    assert.equal(await page.locator('#model-base-url').inputValue(), 'https://changed.invalid/v1');
    assert.match(await providers().locator('[aria-current="page"]').innerText(), /界面合成站/);
    await page.evaluate(() => { window.__hierarchy.failSave = false; });
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.waitForFunction(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').baseUrl === 'https://changed.invalid/v1');
    await page.getByRole('button', { name: '将 fixture-vision 设为默认', exact: true }).click();
    await page.waitForFunction(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').flagshipModel === 'fixture-vision');
  });
  await check('供应商切换先保存草稿，删除取消与失败不丢配置，确认后才删除', async () => {
    await page.getByRole('button', { name: /连接选项/ }).click();
    await page.locator('#provider-display-name').fill('界面合成站已保存');
    await providers().getByRole('button', { name: /另一合成站/ }).click();
    await page.waitForFunction(() => document.querySelector('#model-api-key')?.value === 'synthetic-other-key');
    assert.equal(await page.evaluate(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').displayName), '界面合成站已保存');
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await providers().getByRole('button', { name: /另一合成站/ }).count(), 1);
    await page.evaluate(() => { window.__hierarchy.failDelete = true; });
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '确认删除', exact: true }).click();
    await dialog('删除供应商配置').waitFor({ state: 'hidden' });
    assert.equal(await providers().getByRole('button', { name: /另一合成站/ }).count(), 1);
    await page.evaluate(() => { window.__hierarchy.failDelete = false; });
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '确认删除', exact: true }).click();
    await providers().getByRole('button', { name: /另一合成站/ }).waitFor({ state: 'hidden' });
  });
  await check('结果卡合并未验证与详情，无黄色大横条和终态尾标，点击才挂载证据', async () => {
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    const summary = page.locator('#summary-fixture');
    assert.equal(await summary.locator('.task-result-warning,.assistant-turn-tail').count(), 0);
    await summary.getByRole('status').filter({ hasText: '尚未验证' }).waitFor();
    assert.equal(await summary.getByText('独立执行证据', { exact: true }).count(), 0);
    await summary.locator('summary').click(); await summary.getByText('独立执行证据', { exact: true }).waitFor();
    await summary.getByRole('button', { name: '准备检查', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__hierarchy.operations.filter(value => value === 'prepare').length), 1);
    assert.equal(await page.evaluate(() => window.__hierarchy.network), 0);
  });
  await page.goto(origin + '/model-hierarchy?ide=1', { waitUntil: 'domcontentloaded' });
  await providers().waitFor();
  await providers().getByRole('button', { name: /界面合成站/ }).click();
  await page.locator('.provider-editor').waitFor();
  await check('IDE供应商分栏与独立添加/编辑模型保留共享配置和输出上限', async () => {
    await inspect('dark', 'ide-models'); await inspect('light', 'ide-models');
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    const modal = dialog('添加模型');
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('ide-new');
    await modal.getByRole('textbox', { name: '上下文窗口', exact: true }).fill('999');
    await modal.getByRole('button', { name: '保存', exact: true }).click();
    await modal.getByRole('alert').filter({ hasText: '1K 至 2M' }).waitFor();
    await modal.getByRole('textbox', { name: '上下文窗口', exact: true }).fill('128K');
    await modal.getByRole('textbox', { name: '最大输出 Token', exact: true }).fill('4096');
    await modal.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => window.__hierarchy.getProviderOverride('oneapi-ui-fixture').modelCapabilities?.['ide-new']?.maxOutputTokens === 4096);
    await page.getByRole('button', { name: '编辑 ide-new 的能力', exact: true }).click();
    await dialog('编辑模型').waitFor();
    await dialog('编辑模型').getByRole('button', { name: '保存并关闭', exact: true }).click();
    await dialog('编辑模型').waitFor({ state: 'hidden' });
  });
  await check('IDE连接草稿、模型高级能力、搜索及供应商弹窗复用保存屏障', async () => {
    const editor = page.locator('.provider-editor');
    await editor.getByRole('button', { name: '连接选项', exact: true }).click();
    await editor.getByRole('textbox', { name: '供应商名称', exact: true }).fill('界面合成站重命名');
    await editor.getByRole('switch', { name: '启用供应商', exact: true }).uncheck();
    await editor.getByRole('switch', { name: '启用供应商', exact: true }).check();
    await editor.getByRole('textbox', { name: '服务地址', exact: true }).fill('https://fixture.invalid/v1');
    await choose(editor.getByRole('combobox', { name: '接口协议', exact: true }), 'Responses');
    await choose(editor.getByRole('combobox', { name: '接口协议', exact: true }), 'OpenAI 兼容');
    await editor.getByRole('button', { name: '显示输入的密钥', exact: true }).click();
    await editor.getByRole('textbox', { name: 'API Key', exact: false }).fill('synthetic-ui-key');
    await editor.getByRole('button', { name: '隐藏输入的密钥', exact: true }).click();
    await page.getByRole('button', { name: '编辑 ide-new 的能力', exact: true }).click();
    const modal = dialog('编辑模型');
    await modal.getByRole('textbox', { name: '模型 ID', exact: true }).fill('ide-renamed');
    await modal.getByRole('spinbutton', { name: '最大输出 Token', exact: true }).fill('2048');
    await modal.getByRole('spinbutton', { name: '最大输出 Token', exact: true }).fill('');
    await modal.getByRole('spinbutton', { name: '最大输出 Token', exact: true }).fill('2048');
    await modal.getByRole('button', { name: '高级配置', exact: true }).click();
    await choose(modal.getByRole('combobox', { name: '模型输入模态', exact: true }), '支持视觉');
    await choose(modal.getByRole('combobox', { name: '模型输入模态', exact: true }), '自动识别');
    await modal.getByRole('textbox', { name: 'ide-renamed 上下文窗口', exact: true }).fill('256K');
    await choose(modal.getByRole('combobox', { name: '响应档位', exact: true }), '快速响应');
    await choose(modal.getByRole('combobox', { name: '响应档位', exact: true }), '自动识别');
    await choose(modal.getByRole('combobox', { name: 'ide-renamed 工具调用', exact: true }), '支持');
    await choose(modal.getByRole('combobox', { name: 'ide-renamed 工具调用', exact: true }), '自动识别');
    await modal.getByRole('button', { name: '保存并关闭', exact: true }).click();
    await dialog('编辑模型').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '编辑 ide-renamed 的能力', exact: true }).click();
    await dialog('编辑模型').getByRole('button', { name: '关闭编辑模型', exact: true }).click();
    await dialog('编辑模型').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '编辑 ide-renamed 的能力', exact: true }).click();
    await dialog('编辑模型').getByRole('button', { name: '删除模型 ide-renamed', exact: true }).click();
    await page.waitForFunction(() => !window.__hierarchy.getProviderOverride('oneapi-ui-fixture').models.includes('ide-renamed'));
    await page.getByRole('searchbox', { name: '搜索供应商或模型', exact: true }).fill('不存在的供应商');
    await providers().getByText('没有匹配的供应商', { exact: true }).waitFor();
    await page.getByRole('searchbox', { name: '搜索供应商或模型', exact: true }).fill('');
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: '关闭添加供应商', exact: true }).click();
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: '自定义供应商', exact: true }).click();
    await dialog('添加供应商').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '添加供应商', exact: true }).click();
    await dialog('添加供应商').getByRole('button', { name: '界面合成站重命名', exact: true }).click();
    await dialog('添加供应商').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '刷新供应商', exact: true }).click();
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    await dialog('添加模型').getByRole('button', { name: '关闭添加模型', exact: true }).click();
    const tabs = page.getByRole('group', { name: '模型运行位置', exact: true });
    await tabs.getByRole('button', { name: '官方渠道', exact: true }).click();
    await providers().getByRole('button', { name: 'OpenAI', exact: false }).first().waitFor();
    await tabs.getByRole('button', { name: '第三方供应商', exact: true }).click();
    await providers().getByRole('button', { name: /界面合成站/ }).click();
    await page.getByRole('button', { name: '提示词增强', exact: true }).click();
    await page.getByRole('button', { name: '自定义增强模板', exact: true }).click();
    await page.getByRole('textbox', { name: '提示词增强模板', exact: true }).fill('保持代码原意：{{prompt}}');
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await page.waitForFunction(() => window.__hierarchy.operations.some(value => value.payload?.action === 'savePromptEnhancement'));
    await page.getByRole('button', { name: '关闭提示词增强', exact: true }).click();
  });
  await check('IDE删除需要确认，读取/保存失败保留当前编辑稿', async () => {
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '关闭删除供应商配置', exact: true }).click();
    await page.evaluate(() => { window.__hierarchy.failDelete = true; });
    await page.getByRole('button', { name: '删除供应商', exact: true }).click();
    await dialog('删除供应商配置').getByRole('button', { name: '确认删除', exact: true }).click();
    await dialog('删除供应商配置').getByRole('alert').waitFor();
    assert.equal(await page.locator('.mm-provider-list > button').filter({ hasText: '界面合成站' }).count(), 1);
    await page.evaluate(() => { window.__hierarchy.failDelete = false; });
    await dialog('删除供应商配置').getByRole('button', { name: '确认删除', exact: true }).click();
    await dialog('删除供应商配置').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__hierarchy.network), 0);
  });
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.failure = error.stack; process.exitCode = 1; console.error(error);
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
} finally {
  await browser?.close(); await server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
