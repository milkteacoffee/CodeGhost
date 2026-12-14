import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

function multimodalBackendFixture() {
  window.__CODEGHOST_TEST__ = true;
  const originalInvoke = window.__TAURI_INTERNALS__.invoke;
  const fixture = { requests: [], credentials: [], files: new Map(), delay: 0, fail: false, workspaceDelay: 0 };
  window.__multimodalBackend = fixture;
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
  const drawing = canvas.getContext('2d'); drawing.fillStyle = '#254d70'; drawing.fillRect(0, 0, 640, 360);
  drawing.fillStyle = '#fff'; drawing.font = '24px sans-serif'; drawing.fillText('SYNTHETIC GENERATION', 32, 160);
  const png = canvas.toDataURL('image/png').split(',')[1];
  const invoke = async (command, args = {}) => {
    if (command === 'create_project_workspace') {
      if (fixture.workspaceDelay) await new Promise(resolve => setTimeout(resolve, fixture.workspaceDelay));
      return { path: 'D:/fixture/interaction-project', name: args.name, branch: '', has_git: false };
    }
    if (command === 'set_workspace_root' && fixture.workspaceDelay) await new Promise(resolve => setTimeout(resolve, fixture.workspaceDelay));
    if (command === 'get_api_key') { fixture.credentials.push(args.providerId); return 'synthetic-key'; }
    if (command === 'set_api_key') return null;
    if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: ['oneapi', 'oneapi-image'].includes(id) }));
    if (command === 'path_exists') return { success: true, data: fixture.files.has(args.path) };
    if (command === 'read_workspace_attachment') return { kind: 'image', path: args.path, name: 'synthetic.png',
      content: png, size: atob(png).length, mime: 'image/png' };
    if (command === 'write_binary_file') {
      const bytes = Uint8Array.from(atob(args.contentBase64), character => character.charCodeAt(0));
      const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      fixture.files.set(args.path, bytes); return { success: true, data: { path: args.path, bytes: bytes.length, sha256 } };
    }
    if (command === 'write_file') { fixture.files.set(args.path, args.content); return { success: true, data: 'written' }; }
    return originalInvoke(command, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    if (!String(input).startsWith('https://relay.example.test/')) return originalFetch(input, options);
    fixture.requests.push({ url: String(input), body: options?.body ? JSON.parse(String(options.body)) : null });
    if (fixture.delay) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, fixture.delay);
      options?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    });
    if (fixture.fail) return Response.json({ error: { message: 'synthetic rejected' } }, { status: 400 });
    if (String(input).endsWith('/images/generations')) return Response.json({ data: [{ b64_json: png }] });
    throw new Error('未批准的合成协议调用');
  };
}

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'coverage', 'conversation-generation-20261104', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell/Chat/模型中心，对话内多模态生成；独立合成IPC与网络，无真实凭据或付费请求', checks: [], errors: [], blocked: [] };
const coverageEntries = [];
let server, browser, context, page;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
const snapshot = name => page.screenshot({ path: path.join(output, name + '.png'), fullPage: true, animations: 'disabled' });
const fresh = async () => {
  if (page) { coverageEntries.push(...await page.coverage.stopJSCoverage()); await page.close(); }
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(report.origin + '/multimodal-preview'); await page.locator('#chatInput').waitFor();
  await page.waitForFunction(() => window.__multimodal?.read().sessionId === 'multimodal-origin');
};
const send = async prompt => { await page.locator('#chatInput').fill(prompt); await page.locator('#chatInput').press('Enter'); };
const choose = async (label, option) => {
  const control = page.getByRole('combobox', { name: label, exact: true }); await control.scrollIntoViewIfNeeded();
  await control.press('Home');
  const target = page.getByRole('option', { name: option, exact: true });
  const index = Number(await target.getAttribute('data-option-index'));
  for (let offset = 0; offset < index; offset++) await control.press('ArrowDown');
  await control.press('Enter');
};
const center = async () => {
  await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { modalModels: true, mmProvider: 'oneapi' } }));
  await page.getByRole('dialog', { name: '模型中心', exact: true }).waitFor();
  await page.locator('.paste-config-advanced > summary').click();
  await page.getByLabel('已配置模型', { exact: true }).waitFor();
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    cacheDir: path.join(output, 'vite-cache'), appType: 'custom', plugins: [react()],
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/multimodal-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/multimodal-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/multimodal-routing.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); report.origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === report.origin) return route.continue();
    report.blocked.push(route.request().url()); return route.abort();
  });
  await context.addInitScript({ content: `(${interactionBackendFixture.toString()})();(${multimodalBackendFixture.toString()})();` });
  await fresh();
  await check('真实Chat识别生图，保留输入和费用确认，单次Images请求只读明确图片密钥', async () => {
    await send('生成鹅骑自行车图片'); await page.getByLabel('对话生成确认', { exact: true }).waitFor();
    assert.equal(await page.locator('.generation-studio, .workbench-pages-nav').count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '生成鹅骑自行车图片');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    assert.match(await page.getByLabel('对话生成确认', { exact: true }).innerText(), /gpt-image-1.5[\s\S]*合成图片密钥组/);
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await page.getByLabel('对话生成确认').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.locator('#chatInput').inputValue(), '生成鹅骑自行车图片');
    await page.locator('#chatInput').press('Enter'); await page.getByLabel('对话生成确认').waitFor();
    await page.evaluate(() => { window.__multimodalBackend.credentials.length = 0; });
    await page.getByRole('button', { name: '确认生成（可能计费）', exact: true }).click();
    await page.getByAltText('生成图片产物', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.generated-inline-preview img')?.naturalWidth === 640);
    const result = await page.evaluate(() => ({ requests: window.__multimodalBackend.requests, credentials: window.__multimodalBackend.credentials,
      messages: window.__multimodal.read().sessions.work.find(item => item.id === 'multimodal-origin').messages }));
    assert.equal(result.requests.length, 1); assert.match(result.requests[0].url, /\/images\/generations$/);
    assert.equal(result.requests[0].body.model, 'gpt-image-1.5'); assert.deepEqual(result.credentials, ['oneapi-image']);
    assert.ok(result.messages.some(message => message.artifacts?.length)); await snapshot('chat-image-preview');
  });
  await check('视频、语音、音效在原输入框准备对应协议，不打开独立页面或聊天请求', async () => {
    for (const [prompt, model] of [['生成一段落日视频', 'alias-video'], ['生成音频：欢迎使用', 'alias-speech'], ['生成一段下雨音效', 'alias-sfx']]) {
      await fresh(); await send(prompt); await page.getByLabel('对话生成确认', { exact: true }).waitFor();
      assert.match(await page.getByLabel('对话生成确认').innerText(), new RegExp(model));
      assert.equal(await page.locator('.generation-studio').count(), 0);
      assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
      if (model === 'alias-speech') assert.equal(await page.locator('.conversation-generation-prompt').textContent(), '欢迎使用');
    }
  });
  await check('多类型歧义及过期工作台事件不会覆盖当前对话或发送请求', async () => {
    await fresh(); await send('生成图片和视频');
    await page.getByText('本次包含多个素材类型', { exact: false }).waitFor();
    assert.equal(await page.locator('#chatInput').inputValue(), '生成图片和视频');
    assert.equal(await page.getByRole('heading', { name: '生成素材', exact: true }).count(), 0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('codeghost:generation-studio', {
      detail: { prompt: '不属于当前会话', sessionId: 'stale-session', mode: 'work', initialKind: 'video' },
    })));
    assert.equal(await page.getByRole('heading', { name: '生成素材', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('模型切换列表有四类标记；选生成模型携带当前描述，不覆盖默认聊天模型', async () => {
    await fresh(); await page.locator('#chatInput').fill('鹅骑自行车，动画风格'); await page.locator('.sel-model').click();
    for (const label of ['文本', '画图', '视频', '音频 · 语音', '音频 · 音效']) {
      assert.ok(await page.locator('.model-dropdown').getByLabel('模型类型：' + label, { exact: true }).count());
    }
    await snapshot('model-picker-types'); await page.getByRole('button', { name: '选择模型：alias-video', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.sel-model')?.textContent.includes('alias-video'));
    assert.equal(await page.locator('#chatInput').inputValue(), '鹅骑自行车，动画风格');
    assert.equal(await page.locator('.generation-studio').count(), 0);
    await page.locator('#chatInput').press('Enter'); await page.getByLabel('对话生成确认').waitFor();
    assert.match(await page.getByLabel('对话生成确认').innerText(), /alias-video/);
    assert.equal(await page.evaluate(() => window.__multimodal.read().model), 'fixture-chat');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await page.locator('.sel-model').click(); await page.getByRole('button', { name: '选择模型：fixture-chat', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.conversation-generation'));
    assert.match(await page.locator('.sel-model').innerText(), /fixture-chat/);
  });
  await check('模型中心类型标记、生成模型禁设聊天默认、自定义类型保存与重新打开', async () => {
    await fresh(); await center();
    const models = page.getByLabel('已配置模型', { exact: true });
    for (const [model, label] of [['gpt-image-1.5', '画图'], ['alias-video', '视频'], ['alias-speech', '音频 · 语音'], ['vision-chat', '文本']]) {
      const row = models.locator('.mm-model-choice').filter({ has: page.locator('label span', { hasText: model }) });
      assert.equal(await row.getByLabel('模型类型：' + label, { exact: true }).count(), 1);
      if (label !== '文本') assert.equal(await row.getByRole('button', { name: /设为默认|^默认$/ }).count(), 0);
    }
    await page.locator('#custom-model-input').fill('my-custom-video'); await choose('自定义模型输出类型', '视频');
    await page.getByRole('button', { name: '添加自定义模型名', exact: true }).click();
    await page.getByRole('button', { name: '保存配置', exact: true }).click(); await page.evaluate(() => window.__multimodal.flush());
    assert.equal(await page.evaluate(() => window.__multimodal.provider('oneapi').modelCapabilities['my-custom-video'].outputType), 'video');
    assert.equal(await page.evaluate(() => window.__multimodal.provider('oneapi').flagshipModel), 'fixture-chat');
    await snapshot('model-center-types');
    await page.setViewportSize({ width: 1100, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await snapshot('model-center-types-desktop-1100'); await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole('button', { name: '关闭模型中心', exact: true }).click(); await center();
    const row = page.locator('.mm-model-choice').filter({ hasText: 'my-custom-video' });
    assert.equal(await row.getByLabel('模型类型：视频', { exact: true }).count(), 1);
    await row.getByRole('button', { name: '配置生成协议：my-custom-video', exact: true }).click();
    await page.getByLabel('多模态与生成配置', { exact: true }).waitFor();
    assert.match(await page.getByRole('combobox', { name: '生成请求形态', exact: true }).innerText(), /自定义协议/);
    assert.equal(await page.getByLabel('生成模型', { exact: true }).inputValue(), 'my-custom-video');
    assert.equal(await page.getByLabel('启用此独立生成端点（仍须每次费用审批）').isChecked(), false);
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await snapshot('custom-video-protocol');
    await page.getByLabel('自定义生成映射', { exact: true }).fill(JSON.stringify({ route: '/my-video', auth: 'bearer',
      body: { model: '$model', prompt: '$prompt' }, output: { encoding: 'base64', field: 'data.content' } }));
    await page.getByLabel('确认生成凭据授权', { exact: true }).check();
    await page.getByRole('button', { name: '确认引用地址与密钥分组', exact: true }).click();
    await page.getByLabel('启用此独立生成端点（仍须每次费用审批）').check();
    await page.getByRole('button', { name: '保存生成配置', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[aria-label="模型生成协议配置"]')
      && window.__multimodal.endpoints().some(endpoint => endpoint.models.includes('my-custom-video') && endpoint.enabled));
    const custom = await page.evaluate(() => window.__multimodal.endpoints().find(endpoint => endpoint.models.includes('my-custom-video')));
    assert.equal(custom.shape, 'custom'); assert.equal(custom.kind, 'video'); assert.equal(custom.providerId, 'oneapi');
    assert.equal(custom.custom.route, '/my-video'); assert.equal(custom.custom.output.field, 'data.content');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('切换会话或修改草稿使未执行确认失效且不清除原输入', async () => {
    await fresh(); await send('生成会话图片'); await page.getByLabel('对话生成确认').waitFor();
    await page.locator('#chatInput').fill('另一个尚未发送的提示词');
    await page.waitForFunction(() => !document.querySelector('.conversation-generation'));
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await send('生成会话图片'); await page.getByLabel('对话生成确认').waitFor();
    await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { sessionId: 'multimodal-other' } }));
    await page.waitForFunction(() => !document.querySelector('.conversation-generation'));
    await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { sessionId: 'multimodal-origin' } }));
    await page.waitForFunction(() => document.querySelector('#chatInput')?.value === '生成会话图片');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('后台生成仍回原会话，不覆盖另一个会话草稿，不并发启动文本任务', async () => {
    await fresh(); await page.evaluate(() => { window.__multimodalBackend.delay = 5000; });
    await send('生成后台图片'); await page.getByLabel('对话生成确认').waitFor();
    await page.getByRole('button', { name: '确认生成（可能计费）', exact: true }).click();
    await page.waitForFunction(() => window.__multimodalBackend.requests.length === 1);
    await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { sessionId: 'multimodal-other' } }));
    await page.waitForFunction(() => window.__multimodal.read().sessionId === 'multimodal-other');
    await send('另一会话尚未发送的文本任务');
    await page.locator('#toast').filter({ hasText: '有素材正在生成' }).waitFor();
    await page.waitForFunction(() => window.__multimodal.read().sessions.work.find(item => item.id === 'multimodal-origin')?.status === 'done');
    assert.equal(await page.locator('#chatInput').inputValue(), '另一会话尚未发送的文本任务');
    const state = await page.evaluate(() => window.__multimodal.read());
    assert.ok(state.sessions.work.find(item => item.id === 'multimodal-origin').messages.some(message => message.artifacts?.length));
    assert.equal(state.sessions.work.find(item => item.id === 'multimodal-other').messages.length, 1);
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 1);
  });
  await check('新草稿生成创建原始目标会话，结果和预览不丢失，桌面窗口无溢出', async () => {
    await fresh(); await page.evaluate(() => window.__multimodal.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
    await page.waitForFunction(() => !window.__multimodal.read().sessionId);
    await send('生成新会话图片'); await page.getByLabel('对话生成确认').waitFor();
    await page.getByRole('button', { name: '确认生成（可能计费）', exact: true }).click();
    await page.getByAltText('生成图片产物', { exact: true }).waitFor();
    const session = await page.evaluate(() => { const state = window.__multimodal.read(); return state.sessions.work.find(item => item.id === state.sessionId); });
    assert.ok(session.id && session.id !== 'multimodal-origin'); assert.equal(session.messages.length, 2);
    assert.equal(session.messages[0].text, '生成新会话图片'); assert.ok(session.messages[1].artifacts?.length);
    assert.equal(await page.locator('#chatInput').inputValue(), '');
    await page.setViewportSize({ width: 1100, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await snapshot('inline-new-session-1100'); await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('取消本地等待、上游失败都在原对话记录，保留计费风险提示', async () => {
    for (const cancel of [true, false]) {
      await fresh(); await page.evaluate(cancel => { window.__multimodalBackend.delay = cancel ? 5000 : 0; window.__multimodalBackend.fail = !cancel; }, cancel);
      await send('生成一张晴天图片'); await page.getByLabel('对话生成确认').waitFor();
      await page.getByRole('button', { name: '确认生成（可能计费）', exact: true }).click();
      await page.waitForFunction(() => window.__multimodalBackend.requests.length === 1);
      if (cancel) await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
      await page.waitForFunction(() => window.__multimodal.read().sessions.work.find(item => item.id === 'multimodal-origin')?.status === 'err');
      const message = await page.evaluate(() => window.__multimodal.read().sessions.work.find(item => item.id === 'multimodal-origin').messages.at(-1));
      assert.match(message.text, /生成未完成[\s\S]*可能计费/); assert.deepEqual(message.artifacts, []);
      assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 1);
    }
  });
  await check('切换Agent清除生成选择与旧确认，未配置/多协议/类型冲突均保留输入且零请求', async () => {
    await fresh(); await page.locator('.sel-model').click();
    await page.getByRole('button', { name: '选择模型：alias-video', exact: true }).click();
    await send('落日中的海岸'); await page.getByLabel('对话生成确认').waitFor();
    await choose('选择自定义 Agent', '合成只读助手');
    await page.waitForFunction(() => !document.querySelector('.conversation-generation'));
    assert.match(await page.locator('.sel-model').innerText(), /fixture-chat/);
    assert.equal(await page.locator('#chatInput').inputValue(), '落日中的海岸');
    await page.locator('.sel-model').click(); await page.getByRole('button', { name: '选择模型：alias-video', exact: true }).click();
    await send('生成一张图片'); await page.locator('#toast').filter({ hasText: '类型不同' }).waitFor();
    await page.evaluate(() => window.__multimodal.saveEndpoints([]));
    await send('落日中的海岸'); await page.locator('#toast').filter({ hasText: '尚未配置' }).waitFor();
    assert.equal(await page.locator('#chatInput').inputValue(), '落日中的海岸');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await fresh(); await page.evaluate(() => { const endpoints = window.__multimodal.endpoints();
      window.__multimodal.saveEndpoints([...endpoints, { ...endpoints[0], id: 'second-image-protocol' }]); });
    await send('生成一张图片'); await page.locator('#toast').filter({ hasText: '多个生成协议' }).waitFor();
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('空白会话显式选模不污染文本默认，完成后继续沿用当前生成选择', async () => {
    await fresh(); await page.evaluate(() => window.__multimodal.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
    await page.waitForFunction(() => !window.__multimodal.read().sessionId);
    await page.locator('.sel-model').click();
    await choose('模型密钥分组', '图片专用组');
    await page.getByRole('button', { name: '选择模型：gpt-image-1.5', exact: true }).click();
    await send('蓝色自行车上的鹅'); await page.getByLabel('对话生成确认').waitFor();
    await page.getByRole('button', { name: '确认生成（可能计费）', exact: true }).click();
    await page.getByAltText('生成图片产物', { exact: true }).waitFor();
    assert.match(await page.locator('.sel-model').innerText(), /gpt-image-1.5/);
    assert.equal(await page.evaluate(() => window.__multimodal.read().model), 'fixture-chat');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 1);
  });
  await check('异步准备期间修改草稿或切换会话不创建失效确认，目录变化使待确认失效', async () => {
    await fresh(); await page.evaluate(() => { window.__multimodalBackend.workspaceDelay = 700; });
    await send('生成一张树林图片'); await page.locator('#chatInput').fill('新的未发送描述');
    await page.waitForTimeout(900); assert.equal(await page.getByLabel('对话生成确认').count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '新的未发送描述');
    await page.evaluate(() => { window.__multimodalBackend.workspaceDelay = 0; });
    await send('生成一张树林图片'); await page.getByLabel('对话生成确认').waitFor();
    await page.evaluate(() => window.__multimodal.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'multimodal-origin', patch: { archivedAt: new Date().toISOString() } } }));
    await page.waitForFunction(() => !document.querySelector('.conversation-generation'));
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
    await fresh(); await page.evaluate(() => { window.__multimodalBackend.workspaceDelay = 700;
      window.__multimodal.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'project' } }); });
    await page.waitForFunction(() => !window.__multimodal.read().sessionId);
    await send('生成一张树林图片');
    await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { sessionId: 'multimodal-other' } }));
    await page.waitForTimeout(900); assert.equal(await page.getByLabel('对话生成确认').count(), 0);
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('模型中心配置图片协议及返回入口可用，纯生成分组不发聊天测试', async () => {
    await fresh(); await page.evaluate(() => window.__multimodal.dispatch({ type: 'SET', payload: { modalModels: true, mmProvider: 'oneapi-image' } }));
    await page.getByRole('dialog', { name: '模型中心', exact: true }).waitFor();
    await page.getByRole('button', { name: '配置图片生成协议', exact: true }).click();
    await page.getByLabel('模型生成协议配置').waitFor();
    assert.equal(await page.getByLabel('生成模型', { exact: true }).inputValue(), 'gpt-image-1.5');
    await page.getByRole('button', { name: '返回模型列表', exact: true }).click();
    await page.locator('.paste-config-advanced > summary').click();
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.locator('#toast').filter({ hasText: '当前分组只有生成模型' }).waitFor();
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  await check('既有模型可手动修改输出类型并持久化，图片输入能力不冒充画图输出', async () => {
    await fresh(); await center(); await page.locator('.mm-tuning > summary').filter({ hasText: '模型能做什么' }).click();
    await choose('编辑模型', 'vision-chat'); await choose('模型输出类型', '画图');
    const row = page.locator('.mm-model-choice').filter({ hasText: 'vision-chat' });
    assert.equal(await row.getByLabel('模型类型：画图', { exact: true }).count(), 1);
    assert.equal(await row.getByRole('button', { name: /设为默认|^默认$/ }).count(), 0);
    await page.getByRole('button', { name: '保存配置', exact: true }).click(); await page.evaluate(() => window.__multimodal.flush());
    assert.equal(await page.evaluate(() => window.__multimodal.provider('oneapi').modelCapabilities['vision-chat'].outputType), 'image');
    assert.equal(await page.evaluate(() => window.__multimodalBackend.requests.length), 0);
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.blocked, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1; if (page) await snapshot('failure').catch(() => {}); }
finally {
  if (page) { coverageEntries.push(...await page.coverage.stopJSCoverage().catch(() => [])); }
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverageEntries));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close(); console.log(JSON.stringify({ output, ...report }, null, 2));
}
