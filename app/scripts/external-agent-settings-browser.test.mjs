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
const output = path.join(environment.repositoryRoot, '.dgb-local/model-access-routing-20261209/browser');
await mkdir(output, { recursive: true });
const report = { checks: [], errors: [], scope: '真实 Chrome 与双端生产组件；合成账号、CLI、KV；无真实 CLI/Provider 请求' };
let server, browser;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  server.middlewares.use('/external-agents', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(await server.transformIndexHtml('/external-agents',
      '<!doctype html><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/external-agent-settings.browser.tsx"></script>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  for (const ide of process.argv.includes('--pc') ? [false] : [false, true]) {
    const context = await browser.newContext({ viewport: { width: ide ? 1100 : 1440, height: 960 }, reducedMotion: 'reduce' });
    await context.addInitScript(interactionBackendFixture);
    await context.addInitScript(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      const keys = new Map();
      const state = { catalogs: [], configs: [], calls: [], runs: new Map(), conflict: false, sequence: 0, readFailure: false };
      window.__externalFixture = state;
      window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
        if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: keys.has(id) }));
        if (command === 'get_api_key') return keys.get(args.providerId) ?? '';
        if (command === 'set_api_key') { keys.set(args.providerId, args.apiKey); return; }
        if (command === 'discover_model_catalog') {
          state.catalogs.push(args.baseUrl);
          return [{ id: 'synthetic-gateway-model', capabilities: { tools: true } },
            { id: 'custom-agent/routed', capabilities: { tools: true } },
            { id: 'image-source', capabilities: { outputType: 'image' } }];
        }
        if (command !== 'external_agent') return original(command, args);
        const request = args.request; state.calls.push({ ...request, workspacePath: args.workspacePath });
        if (request.command === 'read') return { configs: state.configs };
        if (request.command === 'save') {
          if (state.conflict) throw Error('CLI 配置已在另一端修改，请重新读取后保存；当前草稿保留');
          state.configs = [...state.configs.filter(item => item.kind !== request.config.kind), request.config]; return { configs: state.configs };
        }
        if (request.command === 'probe' || request.command === 'start') {
          const result = { runId: 'fixture-' + ++state.sequence, timedOut: false, probe: request.command === 'probe',
            snapshot: { running: true, exit_code: null, stdout: '', stderr: '' } };
          state.runs.set(result.runId, result); return structuredClone(result);
        }
        const run = state.runs.get(request.runId); if (!run) throw Error('unknown fixture run');
        if (request.command === 'status' && state.readFailure) throw Error('合成输出读取失败');
        if (request.command === 'stop') { run.snapshot.running = false; run.snapshot.exit_code = 1; }
        if (run.probe) { run.snapshot.running = false; run.snapshot.exit_code = 0; run.snapshot.stdout = 'fixture-cli 1.0'; }
        else run.snapshot.stdout = 'fixture: executing task';
        return structuredClone(run);
      };
      window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    });
    const page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/external-agents' + (ide ? '?ide' : ''), { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '原生订阅 / CLI', exact: true }).click();
    const program = page.getByRole('textbox', { name: '官方 CLI 程序位置' }); await program.waitFor(); await program.fill('D:/fixture-tools/codex.exe');
    await page.getByRole('textbox', { name: 'CLI 模型 ID', exact: true }).fill('fixture-model');
    await page.getByRole('button', { name: '检查版本', exact: true }).click();
    await page.getByText('版本检查已结束', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('CLI 输出', { exact: true }).textContent(), 'fixture-cli 1.0');
    assert.ok(await page.evaluate(() => window.__externalFixture.configs.some(item => item.kind === 'codex' && item.model === 'fixture-model')));
    report.checks.push((ide ? 'IDEA' : 'PC') + ' CLI 配置自动保存、版本检查、输出可选中');
    const task = page.getByRole('textbox', { name: 'CLI 任务', exact: true }); await task.fill('检查并修复独立夹具');
    await page.getByRole('button', { name: '执行任务', exact: true }).click();
    await page.getByText('CLI 正在执行', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '执行任务', exact: true }).isDisabled(), true);
    await page.evaluate(() => { window.__externalFixture.readFailure = true; });
    await page.getByRole('button', { name: '读取输出', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成输出读取失败' }).waitFor();
    await page.evaluate(() => { window.__externalFixture.readFailure = false; });
    await page.getByRole('button', { name: '停止任务', exact: true }).click();
    await page.getByText('CLI 已退出 · 退出码 1', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__externalFixture.calls.filter(item => item.command === 'start').length), 1);
    report.checks.push((ide ? 'IDEA' : 'PC') + ' 执行时禁止重复提交，读取失败不重放，停止后收敛');
    await page.getByRole('button', { name: 'Kimi CLI', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '执行任务', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: 'Claude Code', exact: true }).click();
    await page.evaluate(() => { window.__externalFixture.conflict = true; });
    await program.fill('D:/fixture-tools/claude.exe');
    await page.getByRole('button', { name: '检查版本', exact: true }).click();
    await page.getByText(/CLI 配置已在另一端修改/).first().waitFor();
    assert.equal(await program.inputValue(), 'D:/fixture-tools/claude.exe');
    await page.getByRole('button', { name: 'Gemini CLI', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Claude Code', exact: true }).getAttribute('aria-current'), 'page');
    await page.evaluate(() => { window.__externalFixture.conflict = false; });
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.getByRole('button', { name: 'Gemini CLI', exact: true }).click();
    report.checks.push((ide ? 'IDEA' : 'PC') + ' Kimi 授权边界、跨端保存冲突保留草稿并阻止切页');
    if (ide) {
      await page.getByRole('button', { name: 'ZCode CLI', exact: true }).click();
      assert.equal(await page.getByRole('textbox', { name: 'CLI 模型 ID' }).count(), 0);
    } else {
      assert.equal(await page.locator('.mm-provider-list').getByText(/TRAE|ZCode|Cockpit Tools|其他订阅网关|兼容网关/).count(), 0);
    }
    await page.getByRole('button', { name: 'GitHub Copilot', exact: true }).click();
    await page.getByRole('textbox', { name: 'CLI 模型 ID' }).waitFor();
    if (!ide) await page.getByRole('button', { name: '第三方供应商', exact: true }).click();
    for (const name of ide ? ['TRAE', '其他订阅网关', 'Cockpit Tools'] : ['TRAE', 'Cockpit Tools']) {
      await page.getByRole('button', { name: ide ? name + ' 订阅网关' : name, exact: true }).waitFor();
    }
    if (!ide) {
      assert.equal(await page.locator('.mm-provider-list').getByText(/ZCode|其他订阅网关/).count(), 0);
      assert.deepEqual(await page.evaluate(() => window.__externalFixture.catalogs), []);
    }
    for (const theme of ['dark', 'light']) {
      await page.locator('#app').evaluate((element, next) => { element.dataset.theme = next; }, theme);
      await page.screenshot({ path: path.join(output, `${ide ? 'idea' : 'pc'}-${theme}.png`) });
      assert.equal(await page.locator('#app').evaluate(element => element.scrollWidth > element.clientWidth + 2), false);
    }
    const cockpit = page.getByRole('button', { name: ide ? 'Cockpit Tools 订阅网关' : 'Cockpit Tools', exact: true });
    await cockpit.click();
    const address = page.locator(ide ? '.provider-editor input:not([type])' : '#model-base-url').first();
    await address.waitFor({ timeout: 6000 });
    const native = page.getByRole(ide ? 'switch' : 'checkbox', { name: '回复长度跟随模型', exact: true });
    assert.equal(await native.isChecked(), true);
    if (!ide) {
      await address.fill('http://gateway.invalid/v1');
      await page.locator('#model-api-key').fill('synthetic-test-key');
      await page.locator('#model-api-key').blur();
      await page.getByText('远程订阅网关必须使用 HTTPS', { exact: true }).first().waitFor({ timeout: 4000 });
      assert.deepEqual(await page.evaluate(() => window.__externalFixture.catalogs), []);
    }
    await address.fill(ide ? 'http://localhost:9000/v1/responses' : 'http://localhost:9000');
    await address.blur();
    if (!ide) {
      const model = page.locator('[data-model="synthetic-gateway-model"] input[type="checkbox"]');
      await page.getByRole('button', { name: '启用全部对话模型（2）' }).click({ timeout: 6000 });
      assert.equal(await model.isChecked(), true);
      assert.equal(await page.locator('[data-model="custom-agent/routed"] input').isChecked(), true);
      assert.equal(await page.locator('[data-model="image-source"] input').isChecked(), false);
      assert.deepEqual(await page.evaluate(() => window.__externalFixture.catalogs), ['http://127.0.0.1:9000/v1']);
    }
    await native.click();
    await page.getByRole('button', { name: '原生订阅 / CLI', exact: true }).click();
    if (!ide) {
      await page.getByRole('button', { name: 'Codex CLI', exact: true }).waitFor();
      assert.equal(await cockpit.count(), 0);
      await page.getByRole('button', { name: '第三方供应商', exact: true }).click();
    }
    await cockpit.click({ timeout: 6000 });
    await address.waitFor({ timeout: 6000 });
    assert.equal(await address.inputValue(), 'http://127.0.0.1:9000/v1');
    assert.equal(await native.isChecked(), false);
    if (!ide) {
      assert.equal(await page.locator('[data-model="synthetic-gateway-model"] input[type="checkbox"]').isChecked(), true);
      assert.equal(await page.evaluate(() => window.__externalFixture.catalogs.every(url => url === 'http://127.0.0.1:9000/v1')), true);
    }
    assert.equal(await page.locator('.mm-provider-list button').filter({ hasText: 'Cockpit Tools' }).count(), 1);
    await page.screenshot({ path: path.join(output, (ide ? 'idea' : 'pc') + '-gateway.png') });
    report.checks.push((ide ? 'IDEA' : 'PC') + ' 分类隔离、Copilot 模型选择、订阅网关复用');
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close();
}
console.log(JSON.stringify(report, null, 2));
