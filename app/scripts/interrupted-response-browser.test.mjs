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
const output = path.resolve(process.env.CODEGHOST_INTERRUPTED_OUTPUT ??
  path.join(environment.repositoryRoot, '.dgb-local', 'interrupted-response-20261106', `browser-${Date.now()}`));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Chat/Shell/reducer/存储；Agent输出与原生IPC为合成边界，无付费请求',
  checks: [], errors: [], external: [], unknown: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  const fixturePlugin = {
    name: 'interrupted-response-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/api/agent.ts')) return;
      const marker = 'export async function runAgent(userMessage: string, options: AgentOptions): Promise<AgentRunResult> {';
      assert.ok(source.includes(marker), '必须定位真实Agent入口，不能静默漏注入');
      return source.replace(marker, `${marker}\n return (window as any).__partialAgent(userMessage, options);`);
    },
  };
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false,
    publicDir: path.join(environment.appRoot, 'public'), plugins: [fixturePlugin, react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true,
      watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/interrupted-response', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/interrupted-response',
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interrupted-response.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const restored = sessionStorage.getItem('codeghost.fixture.partial-restart');
    if (restored) for (const [key, value] of JSON.parse(restored)) window.__interactionBackend.disk.set(key, value);
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'list_configured_providers') return [{ id: 'openai', has_key: true }];
      if (command === 'get_api_key') return args.providerId === 'openai' ? 'synthetic-test-only-no-network' : null;
      if (command === 'read_project_instructions') return [];
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    window.__partialCalls = [];
    window.__partialAgent = async (text, options) => {
      window.__partialCalls.push({ text, history: options.history });
      options.onModelRequest?.();
      window.__partialOptions = options;
      if (text === '无输出失败') throw new Error('合成网络失败');
      if (text === '换轮后无输出失败') {
        options.onStream?.('旧请求正文不应复活');
        options.onModelRequest?.();
        throw new Error('合成第二请求失败');
      }
      options.onStream?.(`部分正文：${text}`);
      options.onThinking?.('仅供展示的合成思考摘要');
      if (text === '最后批次立即失败') throw new Error('合成同步流失败');
      return new Promise((resolve, reject) => {
        window.__partialReject = () => reject(new Error('合成网络中断'));
        window.__partialComplete = () => resolve({ text: '正常完成结果', thinking: '',
          model: options.model, providerId: options.providerId, usage: { inputTokens: 10, outputTokens: 5 },
          toolCalls: 0, rejectedCalls: 0, contextTokens: 15, switched: false, mutated: false });
        options.signal.addEventListener('abort', () => reject(new DOMException('用户取消', 'AbortError')), { once: true });
      });
    };
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(`${origin}/interrupted-response`);
  await page.getByText('原始历史 partial-main', { exact: true }).waitFor();
  const input = page.locator('#chatInput');
  const read = () => page.evaluate(async () => {
    await window.__interruptedResponse.flush();
    return JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions'));
  });
  const start = async text => {
    const count = await page.evaluate(() => window.__partialCalls.length);
    await input.fill(text);
    await page.getByRole('button', { name: '发送任务', exact: true }).click();
    await page.waitForFunction(expected => window.__partialCalls.length === expected, count + 1);
  };
  const settled = () => page.waitForFunction(() =>
    window.__interruptedResponse.snapshot().sessions.work.find(item => item.id === 'partial-main').status !== 'run');
  const partials = disk => disk.work.find(item => item.id === 'partial-main').messages
    .filter(item => item.t === 'text' && item.text?.includes('以下为已接收的部分内容'));
  await check('停止保留部分正文与未完成标记，不丢失最后批次、不保存思考或伪造成功', async () => {
    await start('用户主动停止');
    await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
    await settled();
    const disk = await read();
    assert.equal(partials(disk).length, 1, '停止后已输出正文必须入历史，而不是直接清空');
    assert.match(partials(disk)[0].text, /用户停止[\s\S]*部分正文：用户主动停止/);
    assert.equal(partials(disk)[0].thinking, undefined);
    assert.equal(partials(disk)[0].usage, undefined);
    assert.equal(partials(disk)[0].verification, undefined);
    assert.equal(disk.work[0].badge[1], '已中断');
    assert.equal(disk.work[0].streamText, '');
    assert.equal(await page.getByText('中断回复', { exact: true }).count(), 1);
    assert.equal(await page.locator('.task-result-heading').filter({ hasText: '最终答复' }).count(), 0);
    await page.screenshot({ path: path.join(output, 'stopped-response.png') });
  });
  await check('网络中断同样保留正文和错误，下一轮上下文含明确未完成记录', async () => {
    await start('网络中断场景');
    await page.evaluate(() => window.__partialReject());
    await settled();
    const disk = await read();
    assert.equal(partials(disk).length, 2);
    assert.match(partials(disk).at(-1).text, /执行异常[\s\S]*网络中断场景/);
    assert.equal(disk.work[0].messages.at(-1).t, 'error');
    await start('下一轮正常完成');
    const history = await page.evaluate(() => window.__partialCalls.at(-1).history);
    assert.ok(history.some(item => String(item.content).includes('以下为已接收的部分内容')));
    await page.evaluate(() => window.__partialComplete());
    await settled();
    assert.equal(partials(await read()).length, 2);
  });
  await check('空输出或新模型请求失败不重复保存前一请求正文', async () => {
    for (const text of ['无输出失败', '换轮后无输出失败']) {
      await start(text); await settled();
      const disk = await read();
      assert.equal(partials(disk).length, 2);
      assert.ok(!disk.work[0].messages.some(item => item.text?.includes('旧请求正文不应复活')));
    }
  });
  await check('后台错误只保存到来源会话，迟到回调和重启不重复写入或重放', async () => {
    await start('后台失败内容');
    await page.getByText('独立对照会话', { exact: true }).first().click();
    await page.evaluate(() => window.__partialReject());
    await settled();
    await page.evaluate(() => window.__partialOptions.onStream('不应入库的迟到内容'));
    const disk = await read();
    assert.equal(partials(disk).length, 3);
    assert.equal(disk.work[0].attention, true);
    assert.deepEqual(disk.work[1].messages.map(item => item.text), ['原始历史 partial-other']);
    assert.ok(!JSON.stringify(disk).includes('不应入库的迟到内容'));
    await page.evaluate(() => sessionStorage.setItem('codeghost.fixture.partial-restart',
      JSON.stringify([...window.__interactionBackend.disk])));
    await page.reload();
    await page.getByText('后台失败内容', { exact: true }).waitFor();
    assert.equal(partials(await read()).length, 3);
    assert.equal(await page.evaluate(() => window.__partialCalls.length), 0);
  });
  await check('50毫秒合并前立即失败也保留最后正文，断流凭据不入展示或存储', async () => {
    await start('最后批次立即失败'); await settled();
    let disk = await read();
    assert.equal(partials(disk).length, 4);
    assert.match(partials(disk).at(-1).text, /最后批次立即失败/);
    await start('中断凭据保护');
    await page.evaluate(() => {
      const token = 'sk-' + 'aB9'.repeat(14);
      window.__partialOptions.onStream(`安全正文。\napi_key=${token}\n${token.slice(0, 15)}`);
      window.__partialReject();
    });
    await settled();
    disk = await read();
    assert.equal(partials(disk).length, 5);
    assert.match(partials(disk).at(-1).text, /安全正文/);
    assert.ok(!partials(disk).at(-1).text.includes('sk-'));
    assert.ok(!await page.locator('main').innerText().then(text => text.includes('sk-')));
    assert.equal(await page.getByText('中断回复', { exact: true }).count(), 5);
  });
  report.unknown = await page.evaluate(() => window.__interactionBackend.unknown);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  assert.deepEqual(report.unknown, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack ?? error);
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  if (page) await writeFile(path.join(output, 'browser-v8.json'),
    JSON.stringify(await page.coverage.stopJSCoverage().catch(() => [])));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
}
