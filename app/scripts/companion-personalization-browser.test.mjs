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
import { refinementChecks } from './personalization-refinement-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(environment.repositoryRoot, process.env.CODEGHOST_BROWSER_OUTPUT || '.dgb-local/workspace-profiles-20261209/browser');
await mkdir(output, { recursive: true });
const report = { checks: [], errors: [], external: [], themes: [], browser: environment.browser,
  scope: '真实Chromium浏览器、双端生产设置与PC精灵；合成IPC和模型响应，无个人配置、真实账号或付费请求' };
// 先确认主题已实际应用，再留图；避免把仅修改属性的浅色画面标成深色证据。
async function captureTheme(page, theme, name) {
  await page.locator('#app').evaluate(async (element, value) => {
    element.dataset.theme = value; document.documentElement.dataset.theme = value;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, theme);
  await page.waitForFunction(value => {
    const element = document.querySelector('.personalization-card');
    const channels = element && getComputedStyle(element).backgroundColor.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return channels?.length === 3 && (value === 'dark' ? Math.max(...channels) < 100 : Math.min(...channels) > 180);
  }, theme, { timeout: 10000 });
  const colors = await page.locator('.personalization-card').first().evaluate(element => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, foreground: style.color,
      appTheme: document.getElementById('app').dataset.theme, rootTheme: document.documentElement.dataset.theme };
  });
  report.themes.push({ name, theme, ...colors });
  assert.equal(colors.appTheme, theme); assert.equal(colors.rootTheme, theme);
  const channels = colors.background.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  assert.ok(channels?.length === 3, '卡片应有可识别的实际背景色：' + JSON.stringify(colors));
  assert.ok(theme === 'dark' ? Math.max(...channels) < 100 : Math.min(...channels) > 180,
    '卡片实际背景须跟随主题：' + JSON.stringify(colors));
  await page.screenshot({ path: path.join(output, name), animations: 'disabled' });
}
let server, browser, evidencePage;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  server.middlewares.use('/personalization', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(await server.transformIndexHtml('/personalization',
      '<!doctype html><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/companion-personalization.browser.tsx"></script>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  for (const ide of [false, true]) {
    const context = await browser.newContext({ viewport: { width: ide ? 1100 : 1440, height: 960 }, reducedMotion: 'reduce' });
    await context.addInitScript(interactionBackendFixture);
    await context.addInitScript(() => {
      window.__CODEGHOST_TEST__ = true;
      const disk = window.__interactionBackend.disk;
      const state = { disk, requests: [], calls: [], conflict: false, slow: false, failure: false };
      window.__personalizationFixture = state;
      const provider = { enabled: true, protocol: 'openai', baseUrl: 'https://fixture.invalid/v1', models: ['fixture-chat', 'fixture-work'] };
      disk.set('codeghost.provider-config.v1', JSON.stringify({ providers: { 'oneapi-fixture': provider } }));
      disk.set('codeghost.prefs.v1', JSON.stringify({ providerId: 'oneapi-fixture', model: 'fixture-chat', modelSelectionExplicit: true,
        personalization: { enabled: true, name: '小幽', address: '', frequency: 'occasional', style: 'professional', dialect: 'sichuan', customPrompt: '',
          companionModel: { providerId: 'oneapi-fixture', model: 'fixture-chat' } } }));
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
        if (command === 'plugin:dialog|save') { return 'D:/fixture/CodeGhost-profiles.json'; }
        if (command === 'export_work_profiles') { state.exported = args.content; return; }
        if (command === 'list_configured_providers') { return args.providerIds.map(id => ({ id, has_key: id === 'oneapi-fixture' })); }
        if (command === 'get_api_key') { return 'fixture-key-only'; }
        if (command === 'persistent_kv_list') { return [...disk].map(([key, value]) => ({ key, value })); }
        if (command === 'persistent_kv_get') { return disk.get(args.key) ?? null; }
        if (command === 'persistent_kv_set') { disk.set(args.key, args.value); return; }
        if (command === 'persistent_kv_remove') { disk.delete(args.key); return; }
        if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
          const currentValue = disk.get(args.key) ?? null;
          if (state.conflict && args.key === 'codeghost.prefs.v1' || currentValue !== args.expected
            || args.guards?.some(guard => (disk.get(guard.key) ?? null) !== guard.expected)) { return { swapped: false, currentValue }; }
          if (args.value === null) { disk.delete(args.key); } else { disk.set(args.key, args.value); }
          return { swapped: true, currentValue: args.value };
        }
        if (['native_provider_request', 'curl_provider_request', 'model_request'].includes(command)) { throw Error('测试不允许原生网络'); }
        state.calls.push(command); return original(command, args);
      };
      window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
      const oldFetch = window.fetch;
      window.fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.startsWith('https://fixture.invalid/')) { return oldFetch(input, init); }
        const body = JSON.parse(init.body); state.requests.push(body);
        if (state.failure) { return new Response('{"error":{"message":"synthetic failure"}}', { status: 400 }); }
        if (state.slow) { await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 10000);
          init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); }, { once: true }); }); }
        return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '合成陪伴回复' }, finish_reason: null }] }) + '\n\n'
          + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 15, completion_tokens: 6 } })
          + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      };
    });
    const page = await context.newPage();
    evidencePage = page;
    page.on('pageerror', error => report.errors.push(String(error)));
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) { return route.continue(); }
      report.external.push(route.request().url()); return route.abort();
    });
    await page.goto(origin + '/personalization' + (ide ? '?ide' : ''), { waitUntil: 'domcontentloaded', timeout: 90000 });
    const prefix = ide ? 'IDEA设置组合（精灵为PC组件夹具）' : 'PC';
    const trigger = page.getByRole('button', { name: '和小幽聊天' }); await trigger.waitFor();
    assert.equal(await page.locator('.companion-dock-card').count(), 0);
    assert.ok((await trigger.boundingBox()).width <= 56);
    await trigger.hover(); await page.getByText('小幽 · 待命', { exact: true }).waitFor();
    if (!ide) { await page.screenshot({ path: path.join(output, 'pc-hover.png') }); }
    await page.mouse.move(300, 200); await page.locator('.companion-dock-card').waitFor({ state: 'hidden' });
    await page.getByRole('textbox', { name: '主任务输入' }).fill('救命，报错了，需要帮忙');
    await page.getByText('遇到麻烦了？要不要一起理一理？', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__personalizationFixture.requests.length), 0);
    report.checks.push(prefix + ' 默认收起、悬停展开、本地输入提醒无模型调用');
    await trigger.click();
    const input = page.getByRole('textbox', { name: '和精灵说句话' }); await input.fill('今天有点累');
    await input.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })));
    assert.equal(await page.evaluate(() => window.__personalizationFixture.requests.length), 0);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByText('合成陪伴回复', { exact: true }).waitFor();
    if (!ide) { await page.screenshot({ path: path.join(output, 'pc-chat.png') }); }
    const request = await page.evaluate(() => window.__personalizationFixture.requests[0]);
    assert.equal(request.model, 'fixture-chat'); assert.equal(request.messages.at(-1).content, '今天有点累');
    assert.ok(!request.tools?.length); assert.ok(!JSON.stringify(request).includes('D:/isolated'));
    assert.equal(await page.getByRole('textbox', { name: '主任务输入' }).inputValue(), '救命，报错了，需要帮忙');
    const ledger = await page.evaluate(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.usage-ledger.v1')));
    assert.ok(ledger.entries.some(item => item.purpose === 'companion'));
    report.checks.push(prefix + ' 独立闲聊固定模型、无工具/主任务污染、IME保护与用量归类');
    await page.evaluate(() => { window.__personalizationFixture.slow = true; });
    await input.fill('等一会'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByRole('button', { name: '停止回复', exact: true }).click();
    await page.getByText('已停止，输入已保留。', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '等一会');
    await page.getByRole('button', { name: '关闭精灵聊天' }).click();
    await trigger.click(); assert.equal(await page.getByText('合成陪伴回复', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '关闭精灵聊天' }).click();
    report.checks.push(prefix + ' 停止回复保留草稿、关闭清空小窗记录');
    await page.getByRole('button', { name: '合成成功', exact: true }).click();
    await page.getByText('🎉 这一轮已结束，验证结果见主对话。', { exact: true }).waitFor();
    await page.getByRole('button', { name: '合成失败', exact: true }).click();
    await page.getByText('😵 这一轮没有完成，原因在主对话里。', { exact: true }).waitFor();
    report.checks.push(prefix + ' 任务回执联动成功/失败微反馈，不把命令结束冒充已修复');
    await page.getByRole('button', { name: '打开精灵设置', exact: true }).click();
    await page.getByRole('button', { name: '安静专注', exact: true }).click();
    await page.getByRole('tab', { name: '个性化', exact: true }).or(page.getByRole('button', { name: '个性化', exact: true })).click();
    await page.getByRole('textbox', { name: '您怎么称呼 Agent', exact: true }).fill('小芽');
    await page.getByRole('textbox', { name: 'Agent 怎么称呼您', exact: true }).fill('极客');
    await page.getByRole('textbox', { name: '您的身份设定', exact: true }).fill('前端开发');
    await page.getByRole('textbox', { name: 'Agent 的身份设定', exact: true }).fill('导师');
    await page.getByRole('radio', { name: /耐心导师/ }).click();
    await page.getByText('自定义表达规则', { exact: true }).click();
    await page.getByRole('textbox', { name: '自定义风格提示词' }).fill('每段不超过两句话');
    await page.getByRole('tab', { name: '编码精灵', exact: true }).or(page.getByRole('button', { name: '编码精灵', exact: true })).click();
    const mainSelect = page.getByRole('combobox', { name: '主任务模型', exact: true });
    await mainSelect.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await mainSelect.click();
    await page.getByRole('option', { name: /fixture-work/ }).click();
    const companionSelect = page.getByRole('combobox', { name: '陪伴模型', exact: true });
    await companionSelect.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await companionSelect.click();
    await page.getByRole('option', { name: '未选择 · 不自动调用主模型', exact: true }).click();
    await page.getByRole('tab', { name: '编码精灵', exact: true }).or(page.getByRole('button', { name: '编码精灵', exact: true })).click();
    await page.getByRole('switch', { name: '启用编码精灵', exact: true }).waitFor();
    await page.waitForFunction(() => !JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).personalization.companionModel);
    const saved = await page.evaluate(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).personalization);
    assert.equal(saved.name, '小芽'); assert.equal(saved.address, '极客'); assert.equal(saved.style, 'mentor');
    assert.equal(saved.frequency, 'quiet'); assert.equal(saved.customPrompt, '每段不超过两句话'); assert.equal(saved.companionModel, undefined);
    assert.equal(await page.evaluate(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).model), 'fixture-work');
    report.checks.push(prefix + ' 名字/称呼/频率/人设/独立模型跨页保存，共享单一偏好');
    await page.getByRole('tab', { name: '个性化', exact: true }).or(page.getByRole('button', { name: '个性化', exact: true })).click();
    assert.match(await page.getByRole('textbox', { name: 'System Prompt 预览' }).inputValue(), /前端开发/);
    await page.evaluate(() => { window.__personalizationFixture.conflict = true; });
    await page.getByRole('textbox', { name: '您怎么称呼 Agent', exact: true }).fill('未保存名字');
    await page.getByRole('tab', { name: '编码精灵', exact: true }).or(page.getByRole('button', { name: '编码精灵', exact: true })).click();
    await page.getByRole('alert').filter({ hasText: '偏好已变化' }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: '您怎么称呼 Agent', exact: true }).inputValue(), '未保存名字');
    await page.evaluate(() => { window.__personalizationFixture.conflict = false; });
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.getByRole('tab', { name: '编码精灵', exact: true }).or(page.getByRole('button', { name: '编码精灵', exact: true })).click();
    await page.getByRole('switch', { name: '启用编码精灵', exact: true }).click();
    for (const theme of ['dark', 'light']) {
      await captureTheme(page, theme, `${ide ? 'idea' : 'pc'}-${theme}.png`);
    }
    await page.getByRole('tab', { name: '个性化', exact: true }).or(page.getByRole('button', { name: '个性化', exact: true })).click();
    for (const theme of ['dark', 'light']) {
      await captureTheme(page, theme, `${ide ? 'idea' : 'pc'}-persona-${theme}.png`);
    }
    await page.getByRole('tab', { name: '数据同步', exact: true }).or(page.getByRole('button', { name: '数据同步', exact: true })).click();
    await page.getByRole('button', { name: '新建画像', exact: true }).click();
    await page.getByRole('textbox', { name: '画像名称', exact: true }).fill('架构师-Agent');
    await page.getByRole('button', { name: '保存当前配置', exact: true }).click();
    const profile = page.getByRole('button', { name: /架构师-Agent.*fixture-work/ });
    await profile.waitFor(); await profile.click();
    await page.waitForFunction(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).workProfiles.activeId);
    assert.equal(await profile.getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: /默认画像.*原有本机配置/ }).click();
    await page.waitForFunction(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).workProfiles.activeId === null);
    await page.getByRole('button', { name: '导出配置', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__personalizationFixture.exported));
    const archive = await page.evaluate(() => window.__personalizationFixture.exported);
    assert.equal(JSON.parse(archive).format, 'codeghost-work-profiles');
    if (ide) { await page.getByRole('button', { name: '导入配置', exact: true }).click(); }
    else { await page.getByLabel('导入画像文件', { exact: true }).setInputFiles({ name: 'profiles.json', mimeType: 'application/json', buffer: Buffer.from(archive) }); }
    await page.getByText('导入预览', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '确认导入', exact: true }).isEnabled(), false);
    await page.getByRole('checkbox', { name: /我已检查来源与提示词/ }).check();
    await page.getByRole('button', { name: '确认导入', exact: true }).click();
    await page.waitForFunction(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).workProfiles.profiles.length === 2);
    await page.screenshot({ path: path.join(output, `${ide ? 'idea' : 'pc'}-profiles.png`), animations: 'disabled' });
    report.checks.push(prefix + ' 本机画像创建、切换、默认恢复与JSON导出/预览/确认导入，原配置保留');
    await page.getByRole('button', { name: /返回工作区|返回对话/ }).first().click();
    await page.locator('.companion-dock').waitFor({ state: 'hidden' });
    report.checks.push(prefix + ' 保存冲突阻止切页且保留草稿，重试/停用后图标彻底隐藏');
    if (process.env.CODEGHOST_REFINEMENT_CHECKS) { await refinementChecks(page, ide, output, report); }
    await context.close();
  }
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.errors.push(String(error.stack ?? error));
  if (evidencePage && !evidencePage.isClosed()) {
    await evidencePage.screenshot({ path: path.join(output, 'failure.png') });
    await writeFile(path.join(output, 'failure.html'), await evidencePage.content());
    await writeFile(path.join(output, 'failure-operations.json'), JSON.stringify(await evidencePage.evaluate(() => ({
      operations: window.__personalizationFixture.operations,
      prefs: window.__personalizationFixture.disk.get('codeghost.prefs.v1'),
      writes: window.__interactionBackend.kvWrites,
    })), null, 2));
  }
  throw error;
}
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close(); console.log(JSON.stringify(report));
}
