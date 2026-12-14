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
const output = path.join(environment.repositoryRoot, '.dgb-local', 'generation-page-20261103', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实React桌面浏览器；合成原生IPC/供应商，不访问真实凭据，不发送外部请求', checks: [], errors: [], external: [], screenshots: [] };
let server, browser, context, page;
const coverageEntries = [];
const visit = async url => {
  coverageEntries.push(...await page.coverage.stopJSCoverage());
  await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
  await page.goto(url);
};
const check = async (label, operation) => { await operation(); report.checks.push(label); };
const capture = async name => { await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png'); };
const select = async (label, text) => {
  if (label === '素材生成端点') {
    const kind = text.startsWith('语音') ? '语音' : text.startsWith('视频') ? '视频' : '图片';
    const button = page.getByRole('group', { name: '素材类型', exact: true }).getByRole('button', { name: kind, exact: true });
    if (await button.getAttribute('aria-pressed') !== 'true') { await button.click(); }
  }
  if (label.startsWith('素材生成') && label !== '素材生成端点') {
    const options = page.locator('.generation-studio-options');
    if (await options.count() && await options.getAttribute('open') === null) { await options.locator('summary').click(); }
  }
  const control = page.getByRole('combobox', { name: label, exact: true });
  await control.scrollIntoViewIfNeeded();
  await control.evaluate(element => element.focus({ preventScroll: true }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await control.press('Home');
  const option = page.getByRole('option', { name: text, exact: true });
  const index = Number(await option.getAttribute('data-option-index'));
  for (let offset = 0; offset < index; offset += 1) { await control.press('ArrowDown'); }
  await control.press('Enter');
};
const change = async (mode, workspace = '') => {
  await page.evaluate(({ mode, workspace }) => { window.__generationFixture.reset(); window.__generationFixture.change(mode, workspace); }, { mode, workspace });
  await page.waitForTimeout(60);
};
const prepareImage = async (workspace = 'D:/synthetic') => {
  await change('ready', workspace); await select('素材生成端点', '图片 · 图片离线夹具');
  await select('素材生成模型', 'fixture-image-model'); await page.getByLabel('素材输出路径', { exact: true }).fill('assets/goose.png');
};
const next = () => page.locator('.generation-studio').getByRole('button', { name: '生成素材', exact: true }).click();
const confirm = () => page.getByRole('button', { name: '确认发送并生成（可能计费）', exact: true }).click();
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/generation-studio-preview', async (_request, response, nextHandler) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/generation-studio-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/generation-studio.browser.tsx"></script></html>')); }
    catch (error) { nextHandler(error); }
  });
  server.middlewares.use('/generation-media-preview', async (_request, response, nextHandler) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/generation-media-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/generation-preview.browser.tsx"></script></html>')); }
    catch (error) { nextHandler(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
  await page.goto(origin + '/generation-studio-preview'); await page.getByRole('heading', { name: '生成素材', exact: true }).waitFor();
  await check('空配置明确提示，不冒称模型不支持；可以进入配置并返回', async () => {
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.match(await page.locator('.generation-studio').innerText(), /首次使用先连接/);
    await page.getByRole('button', { name: '连接生成服务', exact: true }).click(); await page.getByLabel('多模态与生成配置').waitFor();
    assert.equal(await page.getByLabel('生成端点ID', { exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('生成下载域名', { exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('生成单价', { exact: true }).isVisible(), false);
    await page.getByRole('button', { name: '专业设置（域名、费用与参数限制）', exact: true }).click();
    assert.equal(await page.getByLabel('生成下载域名', { exact: true }).isVisible(), true);
    await page.getByRole('button', { name: '返回生成', exact: true }).click();
    await page.getByRole('button', { name: '语音', exact: true }).click();
    await page.getByRole('button', { name: '生成服务设置', exact: true }).click();
    assert.match(await page.getByRole('combobox', { name: '生成端点预设', exact: true }).innerText(), /语音/);
    assert.equal(await page.getByRole('combobox', { name: '生成种类', exact: true }).locator('.bounded-select-value').innerText(), 'audio-speech');
    await page.getByRole('button', { name: '返回生成', exact: true }).click();
    await page.getByRole('button', { name: '图片', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0); await capture('empty-1440');
  });
  await check('输入框加号提供生成入口并携带用户描述', async () => {
    await page.getByRole('navigation', { name: '主界面功能' }).getByRole('button', { name: '任务对话', exact: true }).click();
    await page.getByRole('button', { name: '添加内容', exact: true }).click();
    await page.getByRole('group', { name: '添加内容选项' }).getByRole('button', { name: '生成素材', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__generationFixture.lastMenuPrompt), '一只鹅骑自行车，动画电影质感');
    await page.getByRole('heading', { name: '生成素材', exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.getByRole('button', { name: '保留当前草稿', exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('codeghost:generation-studio', { detail: { prompt: '确认后才切换的新需求' } })));
    await page.getByRole('button', { name: '使用新需求', exact: true }).click();
    assert.equal(await page.getByLabel('素材生成描述', { exact: true }).inputValue(), '确认后才切换的新需求');
  });
  await check('多个密钥分组必须主动选择，新增预设不覆盖旧配置', async () => {
    await change('groups', 'D:/synthetic');
    assert.match(await page.getByRole('combobox', { name: '素材生成端点', exact: true }).innerText(), /请选择生成服务/);
    assert.equal(await page.locator('.generation-studio').getByRole('button', { name: '生成素材', exact: true }).isDisabled(), true);
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
    await select('素材生成端点', '图片 · 另一个图片分组'); await next();
    assert.match(await page.getByLabel('素材生成费用确认').innerText(), /另一个图片分组/);
    await page.getByRole('button', { name: '返回修改', exact: true }).click();
    await page.getByRole('button', { name: '生成服务设置', exact: true }).click();
    const preset = page.getByRole('combobox', { name: '生成端点预设', exact: true });
    await preset.click(); await page.getByRole('option').nth(1).click();
    await preset.click(); await page.getByRole('option').nth(0).click();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: '保存生成配置', exact: true }).click();
    await page.getByLabel('素材生成描述', { exact: true }).waitFor();
    const endpoints = await page.evaluate(() => window.__generationFixture.endpoints());
    assert.equal(endpoints.length, 3);
    assert.ok(endpoints.some(endpoint => endpoint.id === 'fixture-image-key2'));
    assert.ok(endpoints.some(endpoint => endpoint.id === 'fixture-image'));
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
  });
  await check('保存目录是必填；取消选择、选择失败和授权失败均不发请求', async () => {
    await prepareImage(''); await next(); assert.match(await page.getByRole('alert').innerText(), /保存目录/);
    await page.evaluate(() => { window.__generationFixture.selectedDirectory = null; }); await page.getByRole('button', { name: '选择保存目录', exact: true }).click();
    assert.equal(await page.getByLabel('素材保存目录', { exact: true }).inputValue(), '');
    await page.evaluate(() => { window.__generationFixture.failPick = true; }); await page.getByRole('button', { name: '选择保存目录', exact: true }).click();
    assert.match(await page.getByRole('alert').innerText(), /授权失败/);
    await page.evaluate(() => { window.__generationFixture.failPick = false; window.__generationFixture.selectedDirectory = 'D:/synthetic'; window.__generationFixture.failAuthorize = true; });
    await page.getByRole('button', { name: '选择保存目录', exact: true }).click(); assert.match(await page.getByRole('alert').innerText(), /授权失败/);
    await page.evaluate(() => { window.__generationFixture.failAuthorize = false; }); await page.getByRole('button', { name: '选择保存目录', exact: true }).click();
    assert.equal(await page.getByLabel('素材保存目录', { exact: true }).inputValue(), 'D:/synthetic');
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
  });
  await check('单服务只输入描述即可生成，专业参数默认收起，连续生成自动新文件并保留历史', async () => {
    await change('single', 'D:/synthetic');
    assert.equal(await page.getByLabel('素材生成模型', { exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('素材输出路径', { exact: true }).isVisible(), false);
    assert.match(await page.getByLabel('当前素材模型', { exact: true }).innerText(), /fixture-image-model/);
    await page.getByLabel('素材生成描述', { exact: true }).fill('只输入描述的第一份素材');
    await capture('simple-page-1440'); await next();
    assert.match(await page.getByLabel('素材生成费用确认').innerText(), /generation.example.test/);
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
    await confirm(); await page.locator('.artifact-preview-image').waitFor();
    await capture('simple-success-1440');
    await page.getByLabel('素材生成描述', { exact: true }).fill('第二份素材'); await next(); await confirm();
    await page.getByRole('button', { name: '第 2 次 · 已生成', exact: true }).waitFor();
    const paths = await page.evaluate(() => [...window.__generationFixture.files.keys()].filter(path => path.endsWith('.png')));
    assert.equal(paths.length, 2); assert.notEqual(paths[0], paths[1]);
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 2);
    await page.getByRole('button', { name: '第 1 次 · 已生成', exact: true }).click();
    assert.match(await page.getByLabel('素材生成结果').innerText(), /第一份素材/);
  });
  await check('先确认费用和目录，返回修改不发请求；确认单次生成、真实产物卡和原会话消息', async () => {
    await prepareImage(); await next(); assert.match(await page.getByLabel('素材生成费用确认').innerText(), /费用未知/);
    await page.getByRole('button', { name: '返回修改', exact: true }).click(); await next(); await capture('review-1440'); await confirm();
    await page.getByLabel('素材生成结果', { exact: true }).waitFor(); assert.match(await page.getByLabel('素材生成结果', { exact: true }).innerText(), /1项成功/);
    const result = await page.evaluate(() => ({ count: window.__generationFixture.requests.length, files: [...window.__generationFixture.files.keys()], messages: window.__generationFixture.messages }));
    assert.equal(result.count, 1); assert.deepEqual(result.files, ['assets/goose.png', 'assets/goose.png.generation.json']);
    assert.equal(result.messages.length, 1); assert.equal(result.messages[0].taskWorkspacePath, 'D:/synthetic');
    assert.equal(result.messages[0].artifacts[0].generated.mime, 'image/png'); await capture('success-1440');
    await page.locator('.artifact-preview-image').waitFor();
    assert.equal(await page.locator('.artifact-preview-image').evaluate(element => element.complete && element.naturalWidth > 0), true);
  });
  await check('参考图片和生成描述真正发送，空模型和空描述在确认前校验', async () => {
    await prepareImage(); await select('素材生成模型', '请选择模型'); await next(); assert.match(await page.getByRole('alert').innerText(), /模型/);
    await select('素材生成模型', 'fixture-image-model'); await page.getByLabel('素材生成描述', { exact: true }).fill(''); await next();
    assert.match(await page.getByRole('alert').innerText(), /提示词/);
    await page.getByLabel('素材生成描述', { exact: true }).fill('一只鹅骑自行车，动画感'); await page.getByLabel('素材参考图片', { exact: true }).fill('assets/ref.png');
    await next(); await confirm(); await page.getByLabel('素材生成结果', { exact: true }).waitFor();
    const body = await page.evaluate(() => window.__generationFixture.requests[0].body);
    assert.equal(body.contents[0].parts[0].text, '一只鹅骑自行车，动画感'); assert.ok(body.contents[0].parts[1].inlineData.data);
  });
  await check('切回任务不取消生成且保留草稿，禁止重复发送；显式取消不落占位文件', async () => {
    await prepareImage(); await page.evaluate(() => { window.__generationFixture.mode = 'hold'; }); await next(); await confirm();
    await page.getByRole('button', { name: '取消等待', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回任务对话', exact: true }).click();
    await page.getByLabel('任务对话草稿', { exact: true }).fill('切页后仍保留的任务');
    assert.equal(await page.evaluate(() => window.__generationFixture.aborts), 0);
    await page.getByRole('navigation', { name: '主界面功能' }).getByRole('button', { name: '生成素材', exact: true }).click();
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByLabel('素材生成描述', { exact: true }).inputValue(), '一只鹅骑自行车，动画电影质感');
    assert.equal(await page.getByRole('button', { name: '确认发送并生成（可能计费）', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '取消等待', exact: true }).click(); await page.getByLabel('素材生成结果', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 1); assert.equal(await page.evaluate(() => window.__generationFixture.files.size), 0);
    assert.match(await page.getByLabel('素材生成结果', { exact: true }).innerText(), /可能已计费/); await capture('cancel-1440');
  });
  await check('401、网络错误、纯文本响应和缺Key均显示失败，零占位产物', async () => {
    for (const mode of ['unauthorized', 'network-failure', 'text-only', 'no-key']) {
      await prepareImage(); await page.evaluate(mode => { window.__generationFixture.mode = mode; if (mode === 'no-key') window.__generationFixture.credential = ''; }, mode);
      await next(); await confirm(); await page.getByLabel('素材生成结果', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__generationFixture.files.size), 0);
      assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), mode === 'no-key' ? 0 : 1);
    }
  });
  await check('离开素材页后可完成生成，切回直接预览，任务对话草稿不丢失', async () => {
    await prepareImage(); await page.evaluate(() => { window.__generationFixture.mode = 'hold'; }); await next(); await confirm();
    await page.getByRole('button', { name: '取消等待', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回任务对话', exact: true }).click();
    await page.getByLabel('任务对话草稿', { exact: true }).fill('任务对话仍可编辑');
    await page.evaluate(() => window.__generationFixture.finish());
    await page.waitForFunction(() => window.__generationFixture.messages.length === 1);
    assert.equal(await page.evaluate(() => window.__generationFixture.aborts), 0);
    await page.getByRole('navigation', { name: '主界面功能' }).getByRole('button', { name: '生成素材', exact: true }).click();
    await page.locator('.artifact-preview-image').waitFor();
    await page.getByRole('button', { name: '返回任务对话', exact: true }).click();
    assert.equal(await page.getByLabel('任务对话草稿', { exact: true }).inputValue(), '任务对话仍可编辑');
  });
  await check('语音音色和视频尺寸时长进入原有审批管线', async () => {
    await change('ready', 'D:/synthetic'); await select('素材生成端点', '语音 · 语音离线夹具');
    await select('素材生成音色', 'nova'); await next(); assert.match(await page.getByLabel('素材生成费用确认').innerText(), /fixture-speech-model.*nova/s);
    await page.getByRole('button', { name: '返回修改', exact: true }).click(); await select('素材生成端点', '视频 · 视频离线夹具');
    await select('素材生成尺寸', '720x1280'); await page.getByLabel('素材生成时长', { exact: true }).fill('6'); await next();
    assert.match(await page.getByLabel('素材生成费用确认').innerText(), /720x1280.*6秒/s); await capture('video-review-1440');
  });
  await check('密钥分组须先确认目标地址，引用仅填配置不读取Key', async () => {
    await change('picker'); await select('选择生成密钥分组', '演示中转 · 图片密钥');
    const button = page.getByRole('button', { name: '确认引用地址与密钥分组', exact: true }); assert.equal(await button.isDisabled(), true);
    const before = await page.evaluate(() => window.__generationFixture.calls.filter(command => command === 'get_api_key').length);
    await page.getByLabel('确认生成凭据授权', { exact: true }).check(); await button.click();
    assert.match(await page.getByLabel('引用配置结果').innerText(), /oneapi-picture/);
    assert.equal(await page.evaluate(() => window.__generationFixture.calls.filter(command => command === 'get_api_key').length), before);
    await select('选择生成密钥分组', '不可用地址夹具'); await page.getByRole('alert').waitFor(); assert.equal(await button.isDisabled(), true);
  });
  await check('模型中心公开独立图片协议入口，并携带当前密钥分组而不改变对话协议', async () => {
    await change('model-entry', 'D:/synthetic');
    await page.getByRole('dialog', { name: '模型中心', exact: true }).waitFor();
    await page.getByRole('button', { name: '配置图片生成协议', exact: true }).click();
    await page.getByLabel('多模态与生成配置', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('生成模型', { exact: true }).inputValue(), 'gpt-image-1');
    assert.equal(await page.getByLabel('生成凭据引用', { exact: true }).inputValue(), '');
    assert.equal(await page.getByRole('button', { name: '确认引用地址与密钥分组', exact: true }).isDisabled(), true);
    assert.match(await page.getByLabel('生成实际请求地址', { exact: true }).innerText(), /\/v1\/images\/generations$/);
    assert.equal(await page.evaluate(() => window.__generationFixture.provider('oneapi').protocol), 'responses');
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
    await capture('model-center-image-protocol-1440');
  });
  await check('图片协议可主动切换，错误完整地址即时提示，选项按用途约束', async () => {
    await select('生成请求形态', 'OpenRouter Images · /images');
    assert.match(await page.getByLabel('生成实际请求地址', { exact: true }).innerText(), /\/v1\/images$/);
    await page.getByLabel('生成端点地址', { exact: true }).fill('https://relay.example.test/v1/images/generations');
    assert.match(await page.getByRole('alert').innerText(), /协议不匹配/);
    await select('生成请求形态', 'OpenAI Images · /images/generations、/images/edits');
    assert.equal(await page.getByLabel('生成实际请求地址', { exact: true }).innerText(), 'POST https://relay.example.test/v1/images/generations');
    await select('生成种类', 'audio-sfx');
    assert.match(await page.getByRole('combobox', { name: '生成请求形态', exact: true }).innerText(), /自定义协议/);
    await page.getByLabel('自定义生成映射', { exact: true }).fill('{');
    assert.match(await page.getByRole('alert').innerText(), /修复自定义生成映射 JSON/);
    await page.getByLabel('自定义生成映射', { exact: true }).fill(JSON.stringify({ route: '/create', auth: 'bearer',
      body: { model: '$model', prompt: '$prompt' }, output: { encoding: 'base64', field: 'data.0.b64_json' } }));
    assert.match(await page.getByLabel('生成实际请求地址', { exact: true }).innerText(), /\/create$/);
    await select('生成种类', 'image');
    await select('生成请求形态', 'OpenAI Images · /images/generations、/images/edits');
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
  });
  await check('选中生图专用模型打开工作台，主聊天保持不变，确认分组后只发 Images 请求', async () => {
    await change('ready'); await change('model-entry', 'D:/synthetic');
    await page.getByRole('button', { name: '关闭模型中心', exact: true }).click();
    await page.getByRole('button', { name: '打开入口模型列表', exact: true }).click();
    await page.getByRole('button', { name: '选择供应商：演示中转', exact: true }).click();
    await select('模型密钥分组', '图片密钥');
    await page.getByRole('button', { name: '选择模型：gpt-image-1', exact: true }).click();
    await page.getByLabel('多模态与生成配置', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('当前主聊天模型', { exact: true }).innerText(), 'fixture-chat-model');
    const before = await page.evaluate(() => window.__generationFixture.credentialReads.length);
    await page.getByLabel('确认生成凭据授权', { exact: true }).check();
    await page.getByRole('button', { name: '确认引用地址与密钥分组', exact: true }).click();
    assert.equal(await page.getByLabel('生成凭据引用', { exact: true }).inputValue(), 'oneapi-picture');
    await page.getByLabel('启用此独立生成端点（仍须每次费用审批）', { exact: true }).check();
    await page.getByRole('button', { name: '保存生成配置', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '生成服务已保存' }).waitFor();
    assert.equal(await page.evaluate(() => window.__generationFixture.credentialReads.length), before);
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 0);
    await page.getByLabel('素材生成描述', { exact: true }).waitFor();
    await page.getByLabel('素材生成描述', { exact: true }).fill('一只鹅骑自行车，动画感');
    await page.locator('.generation-studio-options summary').click();
    assert.match(await page.getByLabel('当前生成协议', { exact: true }).innerText(), /OpenAI Images/);
    await next(); await confirm(); await page.getByLabel('素材生成结果', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__generationFixture.requests.length), 1);
    assert.equal(await page.evaluate(() => window.__generationFixture.credentialReads.at(-1)), 'oneapi-picture');
    assert.match(await page.evaluate(() => window.__generationFixture.requests[0].url), /\/v1\/images\/generations$/);
    assert.equal(await page.evaluate(() => window.__generationFixture.requests[0].body.model), 'gpt-image-1');
    assert.equal(await page.getByLabel('当前主聊天模型', { exact: true }).innerText(), 'fixture-chat-model');
    await capture('images-direct-from-model-list-1440');
    await page.getByRole('button', { name: '生成服务设置', exact: true }).click();
    assert.equal(await page.getByLabel('生成凭据引用', { exact: true }).inputValue(), 'oneapi-picture');
    assert.equal(await page.getByLabel('生成模型', { exact: true }).inputValue(), 'gpt-image-1');
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await capture('image-protocol-1024-125-percent');
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('损坏配置可修复，桌面1100窗口无横向溢出，Esc不丢失功能页', async () => {
    await change('corrupt'); assert.match(await page.getByRole('alert').innerText(), /配置损坏/);
    await prepareImage(); await page.setViewportSize({ width: 1100, height: 760 }); await next(); await capture('review-1100');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByLabel('素材生成费用确认', { exact: true }).isVisible(), true);
  });
  await check('本地音频自动提供可播放控件，不自动播放，不请求上游', async () => {
    await visit(origin + '/generation-media-preview?kind=audio');
    await page.getByLabel('音频产物预览', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
    assert.ok(await page.locator('audio').evaluate(element => element.duration > 0 && element.paused && !element.autoplay));
    assert.match(await page.locator('audio').getAttribute('src'), /^data:audio\/wav;base64,/);
    await page.getByRole('button', { name: '打开所在目录', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已在文件管理器中定位素材' }).waitFor();
    await page.evaluate(() => { window.__previewFixture.revealFailure = true; });
    await page.getByRole('button', { name: '打开所在目录', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '未能在文件夹中显示' }).waitFor();
    assert.doesNotMatch(await page.getByLabel('素材生成结果').innerText(), /synthetic-private-path/);
    await page.getByRole('button', { name: '附加第二份素材', exact: true }).click();
    await page.getByRole('button', { name: 'assets/second.wav', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
    assert.ok(await page.evaluate(() => window.__previewFixture.calls.some(call => call.path === 'assets/second.wav')));
    await capture('audio-preview-1100');
  });
  await check('本地视频自动完整性校验并预览，离页释放Blob，返回重新读取；篡改拒绝预览', async () => {
    await visit(origin + '/generation-media-preview?kind=video');
    await page.getByLabel('生成视频预览', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    assert.ok(await page.locator('video').evaluate(element => element.videoWidth > 0 && element.paused && !element.autoplay));
    const original = await page.locator('video').getAttribute('src'); assert.match(original, /^blob:/);
    const binding = await page.evaluate(() => ({ call: window.__previewFixture.calls.find(call => call.command === 'read_generated_video_preview'),
      artifact: window.__previewFixture.outcome.result.result.succeeded[0] }));
    assert.equal(binding.call.expectedSha256, binding.artifact.sha256); assert.equal(binding.call.expectedSize, binding.artifact.bytes);
    assert.equal(binding.call.workspacePath, 'D:/synthetic'); await capture('video-preview-1100');
    await page.getByRole('button', { name: '暂停页面预览', exact: true }).click(); assert.equal(await page.locator('video').count(), 0);
    assert.ok(await page.evaluate(url => window.__previewFixture.revoked.includes(url), original));
    await page.getByRole('button', { name: '恢复页面预览', exact: true }).click(); await page.locator('video').waitFor();
    assert.notEqual(await page.locator('video').getAttribute('src'), original);
    await page.evaluate(() => { window.__previewFixture.tamper = true; });
    await page.getByRole('button', { name: '重新读取预览', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'SHA-256' }).waitFor(); assert.equal(await page.locator('video').count(), 0);
  });
  await check('素材读取和解码失败如实提示，保留记录，不自动重试生成', async () => {
    await visit(origin + '/generation-media-preview?kind=audio&failure=read');
    await page.getByRole('status').filter({ hasText: '无法预览' }).waitFor(); assert.equal(await page.locator('audio').count(), 0);
    await visit(origin + '/generation-media-preview?kind=audio&failure=decode');
    await page.getByRole('status').filter({ hasText: '无法解码' }).waitFor();
    assert.match(await page.getByLabel('素材生成结果').innerText(), /原文件已保留/);
  });
  coverageEntries.push(...await page.coverage.stopJSCoverage());
  await writeFile(path.join(output, 'browser-coverage.json'), JSON.stringify(coverageEntries));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); if (page) await capture('failure').catch(() => {}); throw error; }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ...report, output }, null, 2)); await browser?.close(); await server?.close(); }
