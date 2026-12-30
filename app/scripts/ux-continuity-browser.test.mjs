import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
const output = path.join(env.repositoryRoot, '.dgb-local', 'ux-continuity', String(Date.now()));
await mkdir(output, { recursive: true });
const report = { scope: '桌面 Chrome、真实 React 工作台、合成 IPC 和 SSE，不访问系统剪贴板或真实模型', checks: [], errors: [], external: [] };
let server, browser, page;

// 重载时仅带回合成原生存储。聊天与编辑器实例均由生产代码重新创建。
function installFixture() {
  const { disk } = window.__interactionBackend;
  for (const [key, value] of JSON.parse(sessionStorage.getItem('ux-disk') || '[]')) disk.set(key, value);
  const previous = window.__TAURI_INTERNALS__.invoke;
  window.__CODEGHOST_TEST__ = true;
  window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === 'get_api_key') return 'fixture-only-key';
    if (command === 'path_exists') return { success: true, data: false };
    if (['read_project_instructions', 'read_scoped_project_instructions'].includes(command)) return [];
    if (command === 'history_request' && args?.operation === 'facts_active') return { items: [], snapshot: 'ux-fixture', nextOffset: null };
    const result = await previous(command, args);
    if (command === 'persistent_kv_list') return result.filter(item => !item.key.startsWith('codeghost.message-resource.'));
    return result;
  };
}

async function setup() {
  await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
  await page.evaluate(async () => {
    const { configureClipboardTransport } = await import('/src/api/messageClipboard.ts');
    const { getAgentSettings, saveAgentSettings } = await import('/src/api/agentSettings.ts');
    saveAgentSettings({ ...getAgentSettings(), autoDiscoverSkills: false, autoVerifyAfterEdits: false });
    let clipboard = { text: '', html: '', files: [] };
    configureClipboardTransport({
      write: async (text, html) => { clipboard = { text, html, files: [] }; },
      read: async () => clipboard,
    });
    window.__interaction.dispatch({ type: 'SET', payload: { providerId: 'openai', model: 'gpt-4o', exec: 'autoedit', reviewCollapsed: true } });
    window.uxRequests = [];
    const localFetch = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      if (new URL(url, location.href).origin === location.origin) return localFetch(url, options);
      const request = JSON.parse(options.body);
      const current = request.messages.filter(message => message.role === 'user').at(-1);
      window.uxRequests.push(current.content);
      // 首轮模拟持续生成，后续编辑与重试只需验证提交内容。
      const count = window.uxRequests.length === 1 ? 10 : 1;
      const body = new ReadableStream({
        async start(controller) {
          const emit = value => controller.enqueue(new TextEncoder().encode('data: ' + value + '\n\n'));
          for (let step = 0; step < count; step++) {
            emit(JSON.stringify({ choices: [{ delta: { content: '已收到合成图片。' } }] }));
            if (count > 1) await new Promise(resolve => setTimeout(resolve, 130));
          }
          emit('[DONE]');
          controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
  });
  await page.locator('#chatInput').waitFor();
}

async function check(name, action) {
  console.log('检查', name);
  await action();
  report.checks.push(name);
}

async function pastePictures(field, text, names) {
  return field.evaluate((input, payload) => {
    const data = new DataTransfer();
    data.setData('text/plain', payload.text);
    const images = payload.names.map((name, index) => {
      const canvas = document.createElement('canvas');
      canvas.width = 16; canvas.height = 16;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = index ? '#3874ed' : '#22af44'; ctx.fillRect(0, 0, 16, 16);
      const url = canvas.toDataURL();
      const bytes = Uint8Array.from(atob(url.split(',')[1]), ch => ch.charCodeAt(0));
      data.items.add(new File([bytes], name, { type: 'image/png' }));
      return url;
    });
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true }));
    return images;
  }, { text, names });
}

async function assertPictures(scope, expected) {
  const pics = scope.locator('img.attachment-thumbnail');
  if (expected.length) await pics.nth(expected.length - 1).waitFor();
  assert.deepEqual(await pics.evaluateAll(nodes => nodes.map(img => img.src)), expected);
}

async function checkRequest(count, expected, text) {
  await page.waitForFunction(n => window.uxRequests.length >= n &&
    window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0').status !== 'run', count);
  const requests = await page.evaluate(() => window.uxRequests);
  assert.equal(requests.length, count);
  const content = requests.at(-1);
  assert.deepEqual(content.filter(part => part.type === 'image_url').map(part => part.image_url.url), expected);
  assert.ok(content.some(part => part.type === 'text' && part.text.includes(text)));
}

try {
  server = await createServer({
    root: env.appRoot, configFile: false, envDir: false, appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    plugins: [react(), tailwindcss()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  });
  server.middlewares.use('/ux-continuity', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/ux-continuity', '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
        '<script type="module">import "/src/__tests__/interaction-performance.browser.tsx"; import "/src/globals.css";</script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript({ content: '(' + interactionBackendFixture.toString() + ')();(' + installFixture.toString() + ')();' });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/ux-continuity?fixture=workbench', { timeout: 30000 });
  await setup();
  const input = page.locator('#chatInput');
  const row = page.locator('#chipsRow');
  const target = '按图 B 优化图 A';
  let images;
  await check('许愿小时和分钟无损切换，超限拦截，保留逐项审批', async () => {
    await page.locator('.cg-execution-trigger').click();
    await page.getByRole('menuitemcheckbox', { name: /许愿模式/ }).click();
    const hours = page.getByLabel('开发时间上限（小时）');
    const unit = page.getByLabel('开发时间单位');
    const minutes = page.getByLabel('开发时间上限（分钟）');
    assert.equal(await hours.inputValue(), '0.5');
    for (const value of ['2', '0.5', '1.25']) {
      await hours.fill(value); await unit.selectOption('minutes');
      assert.equal(await minutes.inputValue(), String(Number(value) * 60));
      await unit.selectOption('hours'); assert.equal(await hours.inputValue(), value);
    }
    await input.fill('修复登录超时，补齐回归测试');
    assert.ok(await page.locator('.send-btn').isEnabled());
    await hours.fill('169');
    await page.locator('.cg-wish-controls [role=alert]').waitFor();
    assert.ok(await page.locator('.send-btn').isDisabled());
    await hours.fill('2');
    assert.ok(await page.locator('.send-btn').isEnabled());
    await page.screenshot({ path: path.join(output, 'wish.png') });
    assert.equal(await page.evaluate(() => window.__interaction.read().exec), 'autoedit');
    await page.getByLabel('退出许愿模式').click();
    assert.match(await page.locator('.cg-execution-trigger').innerText(), /边问边审/);
  });

  await check('长句软换行上下移动光标，显式回看历史后可恢复草稿', async () => {
    await page.evaluate(async () => {
      const { promptHistoryKey } = await import('/src/api/promptHistory.ts');
      const key = promptHistoryKey(window.__interaction.read().workspacePath);
      localStorage.setItem(key, JSON.stringify(['较早的任务']));
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    const text = '这行会自动换行，没有显式换行符。'.repeat(24);
    await input.fill(text);
    assert.ok(await input.evaluate(el => el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 2));
    await input.press('ArrowUp');
    assert.equal(await input.inputValue(), text);
    assert.ok(await input.evaluate(el => el.selectionStart < el.value.length));
    await input.press('ArrowDown');
    assert.equal(await input.inputValue(), text);
    await input.press('Alt+ArrowUp');
    assert.equal(await input.inputValue(), '较早的任务');
    await input.press('Alt+ArrowDown');
    assert.equal(await input.inputValue(), text);
  });

  await check('右键剪切和粘贴遵守选区，撤销和重做可还原正文', async () => {
    const menu = async (name, x) => {
      await input.click({ button: 'right', position: { x, y: 8 } });
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    await input.fill('剪切这段，保留这段');
    await input.press('Control+Home');
    for (let index = 0; index < 4; index++) await input.press('Shift+ArrowRight');
    await menu('剪切', 20);
    assert.equal(await input.inputValue(), '，保留这段');
    await input.press('Control+Home');
    await menu('粘贴到输入框', 1);
    assert.equal(await input.inputValue(), '剪切这段，保留这段');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), '，保留这段');
    await input.press('Control+Shift+z');
    assert.equal(await input.inputValue(), '剪切这段，保留这段');
  });
  await check('图文粘贴一次撤销和重做，无残留附件', async () => {
    await input.fill('目标 ');
    images = await pastePictures(input, target, ['A.png', 'B.png']);
    await assertPictures(row, images);
    assert.equal(await input.inputValue(), '目标 ' + target);
    await input.press('Control+z');
    assert.equal(await input.inputValue(), '目标 ');
    await assertPictures(row, []);
    await input.press('Control+y');
    assert.equal(await input.inputValue(), '目标 ' + target);
    await assertPictures(row, images);
  });
  const reverse = [...images].reverse();
  await check('鼠标拖动、方向键排序和顺序撤销', async () => {
    const labels = row.locator('.attachment-image-label');
    assert.deepEqual(await labels.allTextContents(), ['图 A', '图 B']);
    const handles = row.locator('.attachment-sort-handle');
    await handles.first().dragTo(handles.last());
    await assertPictures(row, reverse);
    assert.deepEqual(await labels.allTextContents(), ['图 B', '图 A']);
    await handles.last().press('ArrowLeft');
    await assertPictures(row, images);
    await input.press('Control+z');
    await assertPictures(row, reverse);
    await page.screenshot({ path: path.join(output, 'ordered.png') });
  });
  await check('图文草稿按会话隔离，重载后从合成磁盘恢复原图与顺序', async () => {
    const switchTo = async index => {
      const sessionId = 'interaction-session-' + index;
      await page.evaluate(id => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: id } }), sessionId);
      await page.waitForFunction(id => window.__interaction.read().sessionId === id, sessionId);
    };
    const restore = async () => {
      await page.waitForFunction(() => document.querySelector('.draft-recovery-notice') || document.querySelector('#chipsRow .attachment-thumbnail'));
      const recover = page.locator('.draft-recovery-notice').getByRole('button', { name: '恢复' });
      if (await recover.isVisible()) await recover.click();
      await assertPictures(row, reverse);
      assert.equal(await input.inputValue(), '目标 ' + target);
    };
    await switchTo(1);
    await page.waitForFunction(() => !document.querySelector('#chatInput').value);
    await assertPictures(row, []);
    await switchTo(0); await restore();
    await page.evaluate(async () => {
      await window.__interaction.flush();
      sessionStorage.setItem('ux-disk', JSON.stringify([...window.__interactionBackend.disk]));
    });
    await page.reload({ timeout: 30000 });
    await setup(); await restore();
  });

  await check('发送两张图片按排序提交，生成时展示估测速率，结束后清空', async () => {
    await page.locator('.send-btn').click();
    const speed = page.locator('.stream-rate');
    await speed.waitFor();
    assert.match(await speed.innerText(), /约\s*\d+(\.\d+)?\s*Token\/s/);
    await page.screenshot({ path: path.join(output, 'generating.png') });
    await checkRequest(1, reverse, target);
    await speed.waitFor({ state: 'detached' });
  });

  const last = page.locator('.msg-user').last();
  await check('历史编辑按原序恢复，图文粘贴可撤销，发送修改不覆盖主框草稿', async () => {
    await input.fill('另一条独立草稿');
    await last.hover();
    await last.getByRole('button', { name: '编辑并重发' }).click();
    const editor = page.locator('.inline-message-editor');
    const field = editor.getByLabel('消息内容');
    await assertPictures(editor, reverse);
    assert.equal(await field.inputValue(), '目标 ' + target);
    await field.press('Control+End');
    const extra = await pastePictures(field, '追加内容', ['C.png']);
    await assertPictures(editor, [...reverse, ...extra]);
    assert.equal(await field.inputValue(), '目标 ' + target + '追加内容');
    await field.press('Control+z');
    await assertPictures(editor, reverse);
    assert.equal(await field.inputValue(), '目标 ' + target);
    await field.fill('调整后的目标');
    await editor.getByRole('button', { name: '发送', exact: true }).click();
    await checkRequest(2, reverse, '调整后的目标');
    assert.equal(await input.inputValue(), '另一条独立草稿');
  });
  await check('直接重试保留资源、顺序和正文，无重复请求', async () => {
    await last.hover(); await last.getByRole('button', { name: '重试此消息' }).click();
    await checkRequest(3, reverse, '调整后的目标');
    assert.equal(await input.inputValue(), '另一条独立草稿');
  });
  await check('历史原图缺块仅补缺失项，拦截不完整重试', async () => {
    const removed = await page.evaluate(() => {
      const session = window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0');
      const [first] = session.messages.filter(item => item.t === 'user').at(-1).attachments;
      return window.__interactionBackend.disk.delete('codeghost.message-resource.' + first.resourceId + '.0') && first.name;
    });
    assert.ok(removed);
    await last.hover(); await last.getByRole('button', { name: '重试此消息' }).click();
    const editor = page.locator('.inline-message-editor');
    await editor.getByRole('button', { name: '补充 ' + removed, exact: true }).waitFor();
    await assertPictures(editor, reverse.slice(1));
    assert.ok(await editor.getByRole('button', { name: '发送', exact: true }).isDisabled());
    assert.equal(await page.evaluate(() => window.uxRequests.length), 3);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await input.inputValue(), '另一条独立草稿');
  });
  assert.deepEqual(report.external, []);
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = String(error);
  console.error(error);
  process.exitCode = 1;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png') });
    report.debug = await page.evaluate(() => ({
      requests: window.uxRequests?.length, unknown: window.__interactionBackend?.unknown,
      errors: window.__interaction?.read().sessions.work[0].messages.filter(item => item.t === 'error').map(item => item.text),
    }));
  }
} finally {
  await browser?.close(); await server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(report.status, output);
}
