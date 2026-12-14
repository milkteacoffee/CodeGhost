import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const out = path.resolve('../.dgb-local/history-continuation-20261205/pc-continuation-browser');
await mkdir(out, { recursive: true });
const server = await createServer({ root: process.cwd(), configFile: false, envDir: false, publicDir: path.resolve('public'),
  plugins: [react(), tailwindcss()], appType: 'custom', resolve: { alias: { '@generated/version-history': path.resolve('src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**'] } } });
server.middlewares.use('/continuation', async (_req, res, next) => {
  try { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(await server.transformIndexHtml('/continuation',
    '<html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/desktop-continuation.browser.tsx"></script></html>')); }
  catch (error) { next(error); }
});
await server.listen();
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const report = { checks: [], errors: [], scope: '真实PC Shell/Chat，合成共享磁盘与HTTP IPC；不访问个人历史和真实Provider' };
let browser, page;
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke, fixture = window.__interactionBackend;
    fixture.modelRequests = []; let ended = false;
    const invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return 'independent-synthetic-fixture';
      if (command === 'list_configured_providers') return [{ id: 'openai', has_key: true }];
      if (command === 'workspace_lock_acquire') return 'fixture-lease';
      if (command === 'workspace_lock_release' || command === 'record_model_request') return null;
      if (command === 'get_runtime_environment') return { os: 'windows', architecture: 'x86_64', path_separator: '\\', command_arguments: 'array', shell_assumed: false };
      if (command === 'history_request') return { items: [], total: 0 };
      if (command === 'path_exists') return { success: true, data: args.path === 'D:/fixture/interaction-project' };
      if (command === 'model_trace_status' || command === 'model_trace_policy') return { mode: 'off', retentionDays: 1,
        directory: '', fileCount: 0, totalBytes: 0, maxTotalBytes: 0, maxFiles: 0 };
      if (command === 'http_provider_stream') {
        fixture.modelRequests.push({ args, body: args.request.body });
        args.onChunk.onmessage({ kind: 'headers', status: 200, headers: [['content-type', 'text/event-stream']] });
        args.onChunk.onmessage({ kind: 'data', bytes: [...new TextEncoder().encode('data: ' + JSON.stringify({ choices: [
          { delta: { content: 'PC_CONTINUED_WITH_PLUGIN_HISTORY' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 8 } }) + '\n\ndata: [DONE]\n\n')] });
        return { status: 200, statusText: 'OK', body: '' };
      }
      if (command === 'plugin:http|fetch') {
        const options = args.clientConfig || args;
        const body = options.body || options.data;
        fixture.modelRequests.push({ args, body }); ended = false; return 7;
      }
      if (command === 'plugin:http|fetch_send') return { status: 200, statusText: 'OK', url: 'http://127.0.0.1:12345/v1/chat/completions', headers: [['content-type', 'text/event-stream']], rid: 8 };
      if (command === 'plugin:http|fetch_read_body') {
        if (ended) return [1]; ended = true;
        return [...new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'PC_CONTINUED_WITH_PLUGIN_HISTORY' }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 8 } }) + '\n\ndata: [DONE]\n\n'), 0];
      }
      if (command.startsWith('plugin:http|fetch_cancel')) return null;
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = window.__TAURI__.core.invoke = invoke;
  });
  page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin + '/continuation'); await page.getByRole('group', { name: '用户消息' }).getByText('PLUGIN_ORIGINAL_CONTEXT', { exact: true }).waitFor();
  await page.evaluate(async () => { await window.__codeghostFlushPersistentKv(); });
  // 插件刚完成写入，未触发焦点/周期探针；点击发送必须主动取得此轮正文。
  await page.evaluate(() => {
    const fixture = window.__interactionBackend, saved = JSON.parse(fixture.disk.get('codeghost.sessions'));
    saved.work[0].messages.push({ t: 'user', text: 'PLUGIN_LATEST_REQUIREMENT' }, { t: 'text', text: 'PLUGIN_LATEST_RESULT' });
    saved.work[0].updatedAt = '2026-12-05T12:00:00Z'; fixture.disk.set('codeghost.sessions', JSON.stringify(saved));
  });
  await page.locator('#chatInput').fill('请在PC继续原来的任务');
  await page.getByRole('button', { name: '发送任务', exact: true }).click();
  await page.getByText('PC_CONTINUED_WITH_PLUGIN_HISTORY', { exact: true }).first().waitFor();
  const data = await page.evaluate(async () => { await window.__codeghostFlushPersistentKv(); return {
    requests: window.__interactionBackend.modelRequests, saved: JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')),
    unknown: window.__interactionBackend.unknown }; });
  const requestText = JSON.stringify(data.requests);
  const decodedText = data.requests.map(request => { const body = request.args.clientConfig?.body; return Array.isArray(body) ? new TextDecoder().decode(new Uint8Array(body)) : JSON.stringify(request); }).join('\n');
  assert.match(requestText + decodedText, /PLUGIN_ORIGINAL_CONTEXT/); assert.match(requestText + decodedText, /PLUGIN_LATEST_REQUIREMENT/);
  assert.match(requestText + decodedText, /PLUGIN_LATEST_RESULT/);
  assert.equal(data.saved.work.length, 1); assert.equal(data.saved.work[0].id, 'plugin-original');
  assert.ok(data.saved.work[0].messages.some(message => message.text === 'PC_CONTINUED_WITH_PLUGIN_HISTORY'));
  assert.equal(data.saved.work[0].workspaceKind, 'project');
  report.checks.push('真实PC输入发送主动拉取插件最新正文', '原会话ID和项目绑定保留，最新上下文进入模型请求', 'PC续聊结果回写共享历史');
  report.unknown = data.unknown; report.status = 'passed'; assert.deepEqual(report.errors, []);
  await page.screenshot({ path: path.join(out, 'pc-continued.png') });
} catch (error) { report.status = 'failed'; report.failure = error.stack;
  if (page) { report.state = await page.evaluate(() => ({ text: document.body.innerText, unknown: window.__interactionBackend?.unknown,
    requests: window.__interactionBackend?.modelRequests, saved: window.__interactionBackend?.disk.get('codeghost.sessions'), calls: window.__interactionBackend?.calls })); await page.screenshot({ path: path.join(out, 'failure.png') }); } throw error; }
finally { await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); await server.close(); }
console.log(JSON.stringify(report));
