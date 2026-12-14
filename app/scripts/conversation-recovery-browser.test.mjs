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

// 所有模型、剪贴板和磁盘数据均为合成；不读取用户系统剪贴板或个人会话。
function recoveryBackend() {
  window.__CODEGHOST_TEST__ = true;
  const fixture = window.__recoveryBackend = { requests: [], clipboard: { text: '', html: '' }, rejected: false, aborted: 0 };
  const original = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (command, args = {}) => {
    if (command === 'get_api_key') return 'synthetic-recovery-key';
    if (command === 'read_project_instructions') return [];
    if (command === 'path_exists') return { success: true, data: false };
    if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: id === 'oneapi' }));
    return original(command, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  const fetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    if (!String(input).startsWith('https://reliability.example.test/')) return fetch(input, options);
    fixture.requests.push(JSON.parse(options.body));
    return new Response(new ReadableStream({ start(controller) {
      const send = delta => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'));
      send({ reasoning_content: '第一段：检查当前需求。\n\n最新一段：正在核对执行进度。' });
      send({ content: '已完成部分分析，等待后续响应。' });
      fixture.send = send;
      const abort = () => { fixture.aborted++; controller.error(new DOMException('Synthetic abort', 'AbortError')); };
      options.signal.addEventListener('abort', abort, { once: true });
    } }), { headers: { 'content-type': 'text/event-stream' } });
  };
}

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_RECOVERY_BROWSER_OUTPUT ?? path.join(env.repositoryRoot, '.dgb-local/conversation-recovery-20261207/browser'));
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], external: [], scope: '真实Chrome/Shell/Chat；合成流式模型、磁盘及剪贴板，不代表真实个人供应商或原生系统剪贴板' };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  server = await createServer({ root: env.appRoot, configFile: false, envDir: false, cacheDir: path.join(output, 'vite-cache'),
    plugins: [react(), tailwindcss()], appType: 'custom', resolve: { alias: { '@generated/version-history': env.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/recovery', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/recovery', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module">import "/src/globals.css"; import "/src/__tests__/desktop-reliability.browser.tsx";</script></html>')); } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  context.setDefaultTimeout(10000);
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture); await context.addInitScript(recoveryBackend);
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/recovery'); await page.waitForFunction(() => Boolean(window.__reliability));
  await page.evaluate(() => window.__reliability.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
  await page.waitForFunction(() => Boolean(window.__reliability.snapshot().workspacePath));
  await page.evaluate(async () => {
    const api = await import('/src/api/messageClipboard.ts');
    api.configureClipboardTransport({
      write: async (text, html) => { if (window.__recoveryBackend.rejected) throw new Error('合成权限拒绝'); window.__recoveryBackend.clipboard = { text, html }; },
      read: async () => { if (window.__recoveryBackend.rejected) throw new Error('合成权限拒绝'); return { ...window.__recoveryBackend.clipboard, files: [] }; },
    });
  });
  const input = page.getByRole('textbox', { name: '任务输入框', exact: true });
  await check('文件引用按类型显示为路径块，输入复制和粘贴保留路径且不加模型前缀', async () => {
    await input.fill('请检查这两个文件');
    await page.evaluate(() => { for (const path of ['D:/fixture/源代码.ts', 'D:/fixture/README.md']) window.dispatchEvent(new CustomEvent('codeghost:local-file-reference', { detail: { sessionId: '', path } })); });
    await page.locator('.composer .file-reference-chip').nth(1).waitFor();
    assert.equal(await input.inputValue(), '请检查这两个文件');
    assert.equal(await page.locator('.composer .file-reference-chip [data-file-type="typescript"]').count(), 1);
    await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '复制全部内容', exact: true }).click();
    await page.waitForFunction(() => window.__recoveryBackend.clipboard.text.includes('README.md'));
    assert.doesNotMatch(await page.evaluate(() => window.__recoveryBackend.clipboard.text), /引用本地路径/);
  });
  await check('历史消息一键复制原图和正文，右键粘贴完整回填但不发送', async () => {
    await page.evaluate(async () => {
      const resources = await import('/src/api/messageResources.ts');
      const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
      const attachments = await resources.retainMessageAttachments([{ name: '合成原图.png', path: 'clipboard://fixture', kind: 'image', mime: 'image/png', size: atob(base64).length, content: base64 }]);
      const dispatch = window.__reliability.dispatch;
      dispatch({ type: 'CREATE_SESSION', payload: { id: 'resources-fixture', title: '图文合成历史', model: 'fixture-chat', time: '', status: 'done', badge: ['done', '完成'], meta: '', files: [], chips: [],
        workspacePath: 'D:/fixture/interaction-project', messages: [{ t: 'user', id: 'resource-message', text: '原图与正文一起复制', attachments }] } });
    });
    const copy = page.getByRole('button', { name: '复制正文', exact: true }).last();
    await page.getByRole('button', { name: '预览附件 合成原图.png', exact: true }).click();
    await page.getByRole('dialog', { name: '图片预览', exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog', { name: '图片预览', exact: true }).locator('img').count(), 1);
    await page.getByRole('button', { name: '关闭预览', exact: true }).click();
    await page.getByRole('group', { name: '用户消息', exact: true }).last().hover();
    await copy.click({ button: 'right' }); await page.getByRole('menuitem', { name: '复制全部内容', exact: true }).click();
    await page.waitForFunction(() => window.__recoveryBackend.clipboard.html.includes('data:image/png;base64,'));
    await input.fill('原草稿 '); await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await page.locator('.composer .attachment-card').waitFor();
    assert.equal(await input.inputValue(), '原草稿 原图与正文一起复制');
    assert.equal(await page.locator('.composer .attachment-thumbnail').count(), 1);
    assert.equal(await page.evaluate(() => window.__recoveryBackend.requests.length), 0);
    await page.screenshot({ path: path.join(output, 'message-paste.png') });
    await page.getByRole('button', { name: '移除附件 合成原图.png', exact: true }).click();
  });
  await check('20张图片可粘贴，第21张整体拒绝；剪贴板拒绝权限保持原稿', async () => {
    await page.evaluate(async () => {
      const { clipboardMessageHtml } = await import('/src/api/messageClipboard.ts');
      const image = { name: 'image.png', kind: 'image', mime: 'image/png', path: 'clipboard://fixture', size: 3, content: 'AQID' };
      window.__recoveryBackend.clipboard = { text: '20张合成图片', html: clipboardMessageHtml({ version: 1, text: '20张合成图片', attachments: Array.from({ length: 20 }, (_, i) => ({ ...image, name: 'image' + i + '.png' })) }) };
    });
    await input.fill(''); await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.composer .attachment-card').length === 20);
    await input.fill('必须保留的草稿'); await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await page.getByText('附件数量不能超过20个', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '必须保留的草稿'); assert.equal(await page.locator('.composer .attachment-card').count(), 20);
    await page.evaluate(() => window.__recoveryBackend.rejected = true);
    await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await page.getByText('无法读取系统剪贴板，请在输入框使用 Ctrl+V', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '必须保留的草稿');
    await page.evaluate(() => { window.__recoveryBackend.rejected = false; window.__reliability.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }); });
  });
  await check('最新思考在工具过程下方持续追加，展开自动跟随，手动回看不被拉走', async () => {
    await page.clock.install();
    await input.fill('合成任务：验证超时恢复，请只返回文本。');
    await page.getByRole('button', { name: '发送任务', exact: true }).click();
    await page.waitForFunction(() => window.__recoveryBackend.requests.length === 1);
    await page.locator('.reasoning-latest-text').waitFor();
    assert.match(await page.locator('.reasoning-latest-text').innerText(), /最新一段/);
    assert.equal(await page.locator('.reasoning-latest').evaluate(node => Boolean(node.previousElementSibling?.classList.contains('development-activity'))), true);
    await page.locator('.reasoning-latest summary').click();
    await page.evaluate(() => window.__recoveryBackend.send({ reasoning_content: '\n\n' + Array.from({ length: 100 }, (_, i) => '第' + i + '段：继续核对，所有操作仅使用合成数据。').join('\n\n') }));
    const body = page.locator('.reasoning-latest .reasoning-content');
    await page.waitForFunction(() => document.querySelector('.reasoning-latest .reasoning-content')?.textContent.includes('第99段'));
    await page.waitForFunction(() => { const el = document.querySelector('.reasoning-latest .reasoning-content'); return el.scrollHeight - el.clientHeight - el.scrollTop < 4; });
    await body.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
    await page.evaluate(() => window.__recoveryBackend.send({ reasoning_content: '\n\n最新一段：准备检查超时恢复。' }));
    await page.waitForFunction(() => document.querySelector('.reasoning-latest .reasoning-content')?.textContent.includes('准备检查超时恢复'));
    assert.ok(await body.evaluate(el => el.scrollTop < 5));
    await page.locator('.reasoning-latest summary').click();
    await page.screenshot({ path: path.join(output, 'latest-progress.png') });
  });
  await check('部分响应后90秒超时与并发历史合并不崩溃，保留输出并恢复可输入状态', async () => {
    await page.evaluate(() => {
      const state = window.__reliability.snapshot(), previous = JSON.stringify({ work: state.sessions.work });
      window.__reliability.dispatch({ type: 'REBASE_SAVED_HISTORY', payload: { previous, merged: JSON.stringify({ work: state.sessions.work, historyStore: { revision: 'b'.repeat(64) } }) } });
    });
    await page.clock.fastForward(91_000);
    await page.getByRole('button', { name: '停止当前任务', exact: true }).waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.__reliability.snapshot().sessions.work.find(item => item.id === window.__reliability.snapshot().sessionId)?.status !== 'run');
    assert.match(await page.locator('main.chat').innerText(), /已完成部分分析/);
    assert.equal(await page.getByRole('heading', { name: '界面暂时无法显示' }).count(), 0);
    assert.equal(await page.evaluate(() => Object.values(window.__reliability.snapshot().sessions).every(Array.isArray)), true);
    assert.equal(await page.evaluate(() => window.__recoveryBackend.requests.length), 1, '超时后不得静默重放模型或工具');
    await input.fill('超时之后继续输入'); assert.equal(await input.inputValue(), '超时之后继续输入');
    await page.screenshot({ path: path.join(output, 'timeout-recovered.png') });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1;
  report.layout = await page?.evaluate(() => {
    const rows = []; let element = document.querySelector('#chatInput');
    while (element) { const style = getComputedStyle(element), bounds = element.getBoundingClientRect(); rows.push({ tag: element.tagName, id: element.id, className: element.className, display: style.display, height: bounds.height, width: bounds.width, overflow: style.overflow }); element = element.parentElement; }
    const state = window.__reliability?.snapshot();
    return { rows, state: { ...state, sessions: undefined }, failures: state?.sessions.work.find(item => item.id === state.sessionId)?.messages.filter(item => item.t === 'error'), unknownIpc: window.__interactionBackend?.unknown };
  }).catch(() => null);
  await page?.screenshot({ path: path.join(output, 'failed.png') }).catch(() => {}); }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await context?.close(); await browser?.close(); await server?.close(); console.log(JSON.stringify({ output, ...report }, null, 2)); }
