import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.join(environment.repositoryRoot, '.dgb-local', 'provider-multi-key-20261102', 'browser-' + Date.now());
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实 React 组件、隔离 Chromium、合成系统凭据与目录 IPC；不运行真实模型或桌面',
  checks: [], pageErrors: [], consoleErrors: [], expectedWarnings: [], externalRequests: [], screenshots: [], cleanup: {} };
const rootId = 'oneapi-fixture-station';
const childId = 'oneapi-fixture-claude';
let server, browser, context, page, newGroupId;
const modal = () => page.getByRole('dialog', { name: '模型中心', exact: true });
const keyField = () => modal().locator('#model-api-key');
const check = async (name, action) => {
  try { await action(); report.checks.push({ name, status: 'passed' }); }
  catch (error) { report.checks.push({ name, status: 'failed', error: String(error) }); throw error; }
};
const ready = async () => page.waitForFunction(() => {
  const input = document.getElementById('model-api-key');
  return input && !input.disabled && !input.closest('fieldset[disabled]');
});
const choose = async (label, value) => {
  const select = page.getByRole('combobox', { name: label, exact: true });
  await select.scrollIntoViewIfNeeded();
  await select.evaluate(element => element.focus({ preventScroll: true }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await select.press('Home');
  const index = Number(await page.getByRole('option', { name: value, exact: true }).getAttribute('data-option-index'));
  for (let offset = 0; offset < index; offset += 1) await select.press('ArrowDown');
  await select.press('Enter');
  if (label === '密钥分组') await ready();
};
const saved = async () => {
  await page.evaluate(() => window.__multiView.set({ toast: null }));
  await page.waitForFunction(() => window.__multiView.state().toast === null);
  await ready();
  await modal().getByRole('button', { name: '保存配置', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.__multiView.state().toast));
  assert.match(await page.evaluate(() => window.__multiView.state().toast), /当前密钥分组已保存/);
  await ready();
};
const setUi = async payload => page.evaluate(payload => window.__multiView.set(payload), payload);
const openCenter = async id => {
  await page.waitForFunction(() => Boolean(window.__multiView));
  await setUi({ modalModels: true, modelPanelOpen: false, ...(id ? { mmProvider: id } : {}) });
  await modal().locator('details.paste-config-advanced > summary').click();
  await ready();
};
const capture = async name => { await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true }); report.screenshots.push(name + '.png'); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom',
    plugins: [react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/target/**'] } } });
  server.middlewares.use('/provider-key-groups-preview', async (_request, response, next) => {
    try {
      const html = await server.transformIndexHtml('/provider-key-groups-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app" data-theme="dark"><div id="root"></div></div><script type="module" src="/src/__tests__/provider-key-groups.browser.tsx"></script></html>');
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(() => {
    const rootId = 'oneapi-fixture-station', childId = 'oneapi-fixture-claude';
    const disk = new Map(JSON.parse(sessionStorage.getItem('synthetic-multikey-disk') ?? '[]'));
    const keys = new Map(JSON.parse(sessionStorage.getItem('synthetic-multikey-vault') ?? '[]'));
    if (!disk.has('codeghost.provider-config.v1')) {
      disk.set('codeghost.provider-config.v1', JSON.stringify({ providers: {
        [rootId]: { displayName: '合成中转站', groupName: '标准组', baseUrl: 'https://relay.example/v1', protocol: 'openai',
          models: ['shared-model', 'root-only'], flagshipModel: 'shared-model', enabled: true,
          pricing: { 'shared-model': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 6, multiplier: 0.5 } } },
        [childId]: { parentProviderId: rootId, groupName: 'Claude 组', displayName: '旧名称不应展示',
          models: ['shared-model', 'child-only'], flagshipModel: 'child-only', enabled: true,
          pricing: { 'shared-model': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 6, multiplier: 3 } } },
      }, updatedAt: 'fixture' }));
      keys.set(rootId, 'synthetic-root-secret'); keys.set(childId, 'synthetic-child-secret');
    }
    const persist = () => {
      sessionStorage.setItem('synthetic-multikey-disk', JSON.stringify([...disk]));
      sessionStorage.setItem('synthetic-multikey-vault', JSON.stringify([...keys]));
    };
    persist();
    const fixture = window.__multiIpc = { disk, keys, calls: [], unknown: [], failRead: '', holdRead: '', pending: [], failDelete: '', failDisk: false };
    const invoke = async (command, args = {}) => {
      fixture.calls.push({ command, args });
      const key = args.key;
      if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_get') return disk.get(key) ?? null;
      if (command === 'persistent_kv_migrate_secrets') return 0;
      if (command === 'persistent_kv_set' || command === 'persistent_kv_remove') {
        if (fixture.failDisk && key === 'codeghost.provider-config.v1') throw Error('合成磁盘写入失败');
        if (command === 'persistent_kv_set') disk.set(key, args.value); else disk.delete(key);
        persist(); return;
      }
      if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
        if (fixture.failDisk && key === 'codeghost.provider-config.v1') throw Error('合成磁盘写入失败');
        const currentValue = disk.get(key) ?? null;
        if (args.expected !== currentValue) return { swapped: false, currentValue };
        if (command.endsWith('_guarded') && args.guards.some(guard => (disk.get(guard.key) ?? null) !== guard.expected)) {
          return { swapped: false, currentValue };
        }
        if (args.value === null) disk.delete(key); else disk.set(key, args.value);
        persist(); return { swapped: true, currentValue: args.value };
      }
      if (command === 'get_api_key') {
        const value = keys.get(args.providerId) ?? null;
        if (fixture.holdRead === args.providerId) await new Promise(resolve => fixture.pending.push(resolve));
        if (fixture.failRead === args.providerId) throw Error('合成凭据读取失败');
        return value;
      }
      if (command === 'set_api_key') { keys.set(args.providerId, args.apiKey); persist(); return; }
      if (command === 'delete_api_key') {
        if (fixture.failDelete === args.providerId) throw Error('合成凭据删除失败');
        keys.delete(args.providerId); persist(); return;
      }
      if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: keys.has(id) }));
      if (command === 'discover_model_catalog') return [
        { id: 'shared-model', capabilities: { tools: true } },
        { id: args.apiKey === 'synthetic-root-secret' ? 'catalog-root' : 'catalog-child', capabilities: {} },
      ];
      fixture.unknown.push(command); throw Error('未预期的合成 IPC：' + command);
    };
    window.__CODEGHOST_TEST__ = true;
    window.__TAURI_INTERNALS__ = { invoke };
  });
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'warning') {
      if (message.text().startsWith('CodeGhost 存储：原子更新未保存，已保留待重试操作')) report.expectedWarnings.push(message.text());
      else report.consoleErrors.push(message.text());
    }
    if (message.type() === 'error') {
      if (message.text().includes('合成凭据')) report.expectedWarnings.push(message.text());
      else report.consoleErrors.push(message.text());
    }
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/provider-key-groups-preview'); await openCenter();
  await check('同一中转站只有一个入口，默认组旧密钥完整加载且隐藏', async () => {
    assert.equal(await modal().getByRole('button', { name: '配置 合成中转站', exact: true }).count(), 1);
    assert.equal(await keyField().inputValue(), 'synthetic-root-secret');
    assert.equal(await keyField().getAttribute('type'), 'password');
    assert.equal(await modal().getByRole('combobox', { name: '密钥分组', exact: true }).locator('.bounded-select-value').innerText(), '标准组');
    await modal().getByRole('region', { name: '供应商密钥分组', exact: true }).scrollIntoViewIfNeeded();
    await capture('default-group-dark');
  });
  await check('切换分组隔离密钥、模型和倍率，不改变当前对话模型', async () => {
    await modal().getByRole('combobox', { name: '密钥分组', exact: true }).click();
    await page.getByRole('option', { name: 'Claude 组', exact: true }).click(); await ready();
    assert.equal(await keyField().inputValue(), 'synthetic-child-secret');
    assert.equal(await modal().locator('#model-base-url').getAttribute('readonly'), '');
    await modal().getByRole('button', { name: '展开高级配置', exact: true }).click();
    await choose('计价模型', 'shared-model');
    assert.equal(await modal().getByLabel('模型倍率', { exact: true }).inputValue(), '3');
    assert.equal(await page.locator('#selection').getAttribute('data-provider'), rootId);
  });
  await check('模型目录使用当前组输入密钥，取消切换保留草稿，确认后不串组', async () => {
    await keyField().fill('synthetic-child-draft');
    await modal().getByRole('button', { name: '拉取当前模型', exact: true }).click();
    await modal().getByText('catalog-child', { exact: true }).waitFor();
    const call = await page.evaluate(() => window.__multiIpc.calls.filter(call => call.command === 'discover_model_catalog').at(-1));
    assert.equal(call.args.apiKey, 'synthetic-child-draft'); assert.equal(call.args.providerId, childId);
    page.once('dialog', dialog => dialog.dismiss()); await choose('密钥分组', '标准组');
    assert.equal(await keyField().inputValue(), 'synthetic-child-draft');
    page.once('dialog', dialog => dialog.accept()); await choose('密钥分组', '标准组');
    assert.equal(await keyField().inputValue(), 'synthetic-root-secret');
    assert.equal(await page.evaluate(childId => window.__multiIpc.keys.get(childId), childId), 'synthetic-child-secret');
  });
  await check('显式新增密钥生成空白分组，不增加重复供应商', async () => {
    await modal().getByRole('button', { name: '新增密钥分组', exact: true }).click(); await ready();
    newGroupId = await page.evaluate(() => window.__multiView.state().mmProvider);
    assert.notEqual(newGroupId, rootId); assert.notEqual(newGroupId, childId);
    assert.equal(await keyField().inputValue(), '');
    assert.equal(await modal().getByRole('button', { name: '配置 合成中转站', exact: true }).count(), 1);
    assert.equal(await modal().locator('.mm-model-selection input:checked').count(), 0);
    await keyField().fill('synthetic-third-secret');
    await modal().getByRole('textbox', { name: '分组名称', exact: true }).fill('高倍率组');
    await modal().locator('#custom-model-input').fill('shared-model');
    await modal().getByRole('button', { name: '添加自定义模型名', exact: true }).click();
    await modal().getByRole('button', { name: '展开高级配置', exact: true }).click();
    await modal().getByLabel('输入价 / 1M tokens（¥）', { exact: true }).fill('2');
    await modal().getByLabel('输出价 / 1M tokens（¥）', { exact: true }).fill('6');
    await modal().getByLabel('模型倍率', { exact: true }).fill('4');
    await saved();
    const config = await page.evaluate(id => window.__multiView.config(id), newGroupId);
    assert.equal(config.pricing['shared-model'].multiplier, 4);
    assert.equal(await page.locator('#selection').getAttribute('data-provider'), rootId);
    const raw = await page.evaluate(() => [...window.__multiIpc.disk.values()].join(''));
    for (const secret of ['synthetic-root-secret', 'synthetic-child-secret', 'synthetic-third-secret']) assert.ok(!raw.includes(secret));
    await capture('third-key-saved-dark');
  });
  await check('分组重名被拒绝，不写入另一组或修改已有密钥', async () => {
    await modal().getByRole('textbox', { name: '分组名称', exact: true }).fill('标准组');
    await modal().getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__multiView.state().toast?.includes('不能重复'));
    assert.equal(await page.evaluate(id => window.__multiView.config(id).groupName, newGroupId), '高倍率组');
    await modal().getByRole('textbox', { name: '分组名称', exact: true }).fill('高倍率组');
  });
  await check('供应商改名后所有分组保持同站身份，子组地址不可单独改写', async () => {
    await choose('密钥分组', '标准组');
    await modal().getByRole('textbox', { name: '中转站名称', exact: true }).fill('统一中转站');
    await saved(); await choose('密钥分组', '高倍率组');
    assert.equal(await modal().getByRole('button', { name: '配置 统一中转站', exact: true }).count(), 1);
    assert.equal(await modal().locator('#model-base-url').inputValue(), 'https://relay.example/v1');
    assert.equal(await page.evaluate(id => window.__multiView.config(id).displayName, newGroupId), '统一中转站 · 高倍率组');
  });
  await check('故障队列显式显示供应商和组名，仅保存勾选的连接', async () => {
    await modal().getByRole('button', { name: '配置模型路由', exact: true }).click();
    for (const name of ['统一中转站 · 标准组', '统一中转站 · Claude 组']) {
      await modal().locator('.mm-route-provider').filter({ hasText: name }).getByRole('checkbox').check();
    }
    await modal().getByRole('switch', { name: '开启供应商故障切换', exact: true }).click();
    await modal().getByRole('button', { name: '保存路由策略', exact: true }).click();
    await page.evaluate(() => window.__multiView.flush());
    const routing = await page.evaluate(() => window.__multiView.routing());
    assert.deepEqual(routing.providerOrder, [rootId, childId]); assert.equal(routing.failoverEnabled, true);
    await modal().getByRole('button', { name: '收起模型路由', exact: true }).click();
  });
  await check('快捷选模先浏览供应商/密钥组，同名模型最终绑定准确组', async () => {
    await setUi({ modalModels: false, modelPanelOpen: true });
    await page.getByRole('button', { name: '选择供应商：统一中转站', exact: true }).waitFor();
    assert.equal(await page.locator('.mp-col-prov .mp-tree-item').count(), 1);
    await page.getByRole('button', { name: '选择供应商：统一中转站', exact: true }).click();
    await choose('模型密钥分组', '高倍率组');
    assert.equal(await page.locator('#selection').getAttribute('data-provider'), rootId);
    await capture('model-panel-key-groups-dark');
    await page.getByRole('button', { name: '选择模型：shared-model', exact: true }).click();
    await page.waitForFunction(id => window.__multiView.state().providerId === id, newGroupId);
    assert.equal(await page.locator('.model-dropdown').count(), 0);
  });
  await check('删除取消与凭据失败均保留分组，确认后仅删该组并清理路由', async () => {
    await openCenter(newGroupId);
    page.once('dialog', dialog => dialog.dismiss());
    await modal().getByRole('button', { name: '删除当前密钥分组', exact: true }).click();
    assert.equal(await page.evaluate(id => window.__multiIpc.keys.has(id), newGroupId), true);
    await page.evaluate(id => { window.__multiIpc.failDelete = id; }, newGroupId);
    page.once('dialog', dialog => dialog.accept());
    await modal().getByRole('button', { name: '删除当前密钥分组', exact: true }).click();
    await page.waitForFunction(() => window.__multiView.state().toast?.includes('删除失败'));
    await page.evaluate(({ rootId, newGroupId }) => {
      window.__multiIpc.failDelete = '';
      window.__multiView.saveRouting({ failoverEnabled: true, providerOrder: [rootId, newGroupId], modelOrder: {},
        strategy: 'standard', cheapModel: { providerId: newGroupId, model: 'shared-model' }, readOnlyEconomyEnabled: true });
      return window.__multiView.flush();
    }, { rootId, newGroupId });
    page.once('dialog', dialog => dialog.accept());
    await modal().getByRole('button', { name: '删除当前密钥分组', exact: true }).click(); await ready();
    await page.waitForFunction(rootId => window.__multiView.state().mmProvider === rootId, rootId);
    const result = await page.evaluate(({ rootId, newGroupId }) => ({ root: window.__multiIpc.keys.get(rootId),
      removed: window.__multiIpc.keys.has(newGroupId), routing: window.__multiView.routing(), provider: window.__multiView.state().providerId }), { rootId, newGroupId });
    assert.equal(result.root, 'synthetic-root-secret'); assert.equal(result.removed, false);
    assert.deepEqual(result.routing.providerOrder, [rootId]); assert.equal(result.routing.cheapModel, undefined);
    assert.equal(result.routing.failoverEnabled, false); assert.equal(result.provider, newGroupId);
  });
  await check('凭据读取失败不伪装未配置，修复后重进分组恢复；迟到结果不串组', async () => {
    await page.evaluate(childId => { window.__multiIpc.failRead = childId; }, childId);
    await choose('密钥分组', 'Claude 组');
    await modal().getByText('无法读取系统凭据', { exact: true }).waitFor();
    assert.equal(await keyField().inputValue(), '');
    await page.evaluate(() => { window.__multiIpc.failRead = ''; });
    await choose('密钥分组', '标准组');
    await page.evaluate(childId => { window.__multiIpc.holdRead = childId; }, childId);
    await modal().getByRole('combobox', { name: '密钥分组', exact: true }).click();
    await page.getByRole('option', { name: 'Claude 组', exact: true }).click();
    await page.waitForFunction(() => window.__multiIpc.pending.length > 0);
    assert.equal(await keyField().isEnabled(), false);
    await setUi({ mmProvider: rootId }); await ready();
    await page.evaluate(() => { window.__multiIpc.holdRead = ''; window.__multiIpc.pending.splice(0).forEach(resolve => resolve()); });
    assert.equal(await keyField().inputValue(), 'synthetic-root-secret');
  });
  await check('持久化失败不报保存成功，显式重试后保存与重新加载保持完整', async () => {
    await modal().getByRole('textbox', { name: '分组名称', exact: true }).fill('默认标准组');
    await page.evaluate(() => { window.__multiIpc.failDisk = true; window.__multiView.set({ toast: null }); });
    await modal().getByRole('button', { name: '保存配置', exact: true }).click();
    await page.waitForFunction(() => window.__multiView.state().toast?.startsWith('保存失败：'));
    await page.evaluate(async () => { window.__multiIpc.failDisk = false; await window.__multiView.retry(); });
    await saved();
    await page.reload(); await openCenter();
    assert.equal(await modal().getByRole('textbox', { name: '分组名称', exact: true }).inputValue(), '默认标准组');
    assert.equal(await keyField().inputValue(), 'synthetic-root-secret');
    await choose('密钥分组', 'Claude 组');
    assert.equal(await keyField().inputValue(), 'synthetic-child-secret');
  });
  await check('新增供应商先保存地址，未保存退出可取消，空白配置可单独删除', async () => {
    await modal().getByRole('button', { name: '添加中转站', exact: true }).click(); await ready();
    const added = await page.evaluate(() => window.__multiView.state().mmProvider);
    await modal().getByRole('button', { name: '新增密钥分组', exact: true }).click();
    await page.waitForFunction(() => window.__multiView.state().toast?.includes('请先保存中转站'));
    await modal().getByRole('textbox', { name: '分组名称', exact: true }).fill('未保存草稿');
    page.once('dialog', dialog => dialog.dismiss());
    await modal().getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await modal().count(), 1);
    page.once('dialog', dialog => dialog.accept());
    await modal().getByRole('button', { name: '取消', exact: true }).click();
    await modal().waitFor({ state: 'hidden' }); await openCenter(added);
    assert.equal(await modal().getByRole('textbox', { name: '分组名称', exact: true }).inputValue(), '默认分组');
    page.once('dialog', dialog => dialog.accept());
    await modal().getByRole('button', { name: '删除中转站', exact: true }).click(); await ready();
    await modal().getByRole('button', { name: '配置 统一中转站', exact: true }).click(); await ready();
    assert.equal(await keyField().inputValue(), 'synthetic-root-secret');
  });
  await check('亮色与最小桌面窗口下分组控件可访问、无横向溢出', async () => {
    await page.evaluate(() => document.getElementById('app').setAttribute('data-theme', 'light'));
    await modal().getByRole('region', { name: '供应商密钥分组', exact: true }).scrollIntoViewIfNeeded();
    await capture('key-groups-light');
    await page.setViewportSize({ width: 1024, height: 768 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false);
    await capture('key-groups-light-desktop-compact');
  });
  assert.deepEqual(await page.evaluate(() => window.__multiIpc.unknown), []);
  assert.equal(report.expectedWarnings.length, 3);
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.externalRequests, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error);
  if (page) await capture('failure').catch(() => {});
  throw error;
} finally {
  if (page) {
    const coverage = await page.coverage.stopJSCoverage().catch(() => []);
    await writeFile(path.join(output, 'browser-v8.json'), JSON.stringify(coverage));
  }
  if (context) { await context.close(); report.cleanup.context = 'closed'; }
  if (browser) { await browser.close(); report.cleanup.browser = 'closed'; }
  if (server) { await server.close(); report.cleanup.server = 'closed'; }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, status: report.status, checks: report.checks.length }));
}
