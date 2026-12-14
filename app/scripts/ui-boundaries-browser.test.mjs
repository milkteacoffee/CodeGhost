import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const { appRoot: APP, repositoryRoot: REPO, node: NODE, moduleUrl: PLAYWRIGHT, browser: CHROME,
  versionHistory: VERSION_HISTORY } =
  browserTestEnvironment(import.meta.url);
const OUT = path.join(REPO, '.dgb-local', 'ui-boundaries', 'browser');
const scriptPath = fileURLToPath(import.meta.url);
const fixturePath = `${APP}/src/__tests__/ui-boundaries.browser.tsx`;
const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
const dir = `${OUT}/${runId}`;
const pilot = process.argv.includes('--pilot');
const sha = value => createHash('sha256').update(value).digest('hex');
const norm = value => value.replaceAll('\\', '/');
const report = { schemaVersion: 1, runId, mode: pilot ? 'pilot' : 'full', startedAt: new Date().toISOString(), status: 'running',
  scope: '真实组件、真实 CSS、真实 store；合成配置与内存后端；不测试外部业务、原生系统业务、模型请求或付费生成。',
  environment: { node: norm(process.execPath), activeNode: NODE, chrome: CHROME },
  limitations: ['缩放以 CSS zoom=2 与收窄 viewport 模拟，不等同操作系统 DPI 或浏览器菜单缩放', '审批按钮仅调用 fixture 回调；Worktree 仅打开和呈现，不创建或删除目录', '不读取主机浏览器配置、密钥、凭据库或用户持久数据'],
  checks: [], screenshots: [], pageErrors: [], consoleErrors: [], externalRequests: [], backend: [], cleanup: {} };
let before, server, browser, context, page, origin, current = {}, baseline = new Map();
await mkdir(dir, { recursive: true });
const flush = () => writeFile(`${dir}/report.json`, JSON.stringify(report, null, 2));
async function tree(root) {
  const files = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) Object.assign(files, await tree(full));
    else if (entry.isFile()) files[norm(path.relative(APP, full))] = sha(await readFile(full));
  }
  return files;
}
async function snapshot() {
  const files = { ...await tree(`${APP}/src`), ...await tree(`${APP}/scripts`) };
  for (const name of (await readdir(APP)).filter(name => /^(package.*\.json|tsconfig.*\.json|vite\.config\..*)$/.test(name))) files[name] = sha(await readFile(`${APP}/${name}`));
  files['generated/version-history'] = sha(await readFile(VERSION_HISTORY));
  return { files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))), head: execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim() };
}
async function capture(name) {
  const file = `${dir}/${name.replace(/[^a-z0-9_-]/gi, '_')}.png`;
  await page.screenshot({ path: file, animations: 'disabled' });
  const item = { path: file, sha256: sha(await readFile(file)), ...current }; report.screenshots.push(item); return item;
}
async function check(id, fn) {
  const item = { id, ...current, status: 'running', startedAt: new Date().toISOString() }; report.checks.push(item);
  try { item.observed = await fn(); item.status = 'passed'; }
  catch (error) {
    item.status = 'failed'; item.error = { message: error.message, stack: error.stack };
    if (page && !page.isClosed()) {
      try {
        item.screenshot = await capture(`failure-${report.checks.length}-${id}`);
        const file = `${dir}/failure-${report.checks.length}.html`;
        // 该页面仅含合成数据；不导出 localStorage，也不导出请求头或参数。
        await writeFile(file, await page.content()); item.dom = { path: file, sha256: sha(await readFile(file)) };
        item.layout = await geometry();
      } catch (error) { item.captureError = error.message; }
    }
  }
  if (page && !page.isClosed() && current.width) {
    await page.locator('#app').evaluate(el => el.style.zoom = '').catch(() => {});
    await page.setViewportSize({ width: current.width, height: current.height }).catch(() => {});
    await page.evaluate(() => window.dispatchEvent(new Event('resize'))).catch(() => {});
  }
  await flush(); console.log(`${item.status.toUpperCase()} ${current.theme || ''} ${current.width || ''} ${id}${item.error ? `: ${item.error.message.slice(0, 260)}` : ''}`);
  return item;
}
async function settle() { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function control(label) {
  const area = page.getByRole('complementary', { name: '浏览器验收控件' });
  if (!await area.locator('nav').count()) await area.getByRole('button', { name: '验收控件', exact: true }).evaluate(el => el.click());
  await area.getByRole('button', { name: label, exact: true }).evaluate(el => el.click()); await settle();
}
const read = () => page.evaluate(() => window.__boundariesRead());
async function geometry() {
  return page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    return { viewport: { width: innerWidth, height: innerHeight }, document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      offenders: [...document.querySelectorAll('#app *')].filter(el => { if (!el.getClientRects().length) return false; const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1); }).slice(0, 20).map(el => ({ tag: el.tagName, className: String(el.className), ...rect(el) })),
      panels: [...document.querySelectorAll('[role=dialog], [role=menu], .composer-dropdown, .composer-add-panel, .bounded-select-list, .reference-autocomplete')].filter(el => el.getClientRects().length).map(el => ({ className: el.className, ...rect(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })) };
  });
}
async function inside(locator) {
  await locator.waitFor({ state: 'visible' }); await settle();
  const r = await locator.evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }; });
  assert.ok(r.left >= -1 && r.top >= -1 && r.right <= r.width + 1 && r.bottom <= r.height + 1, `边界超出: ${JSON.stringify(r)}`);
  assert.ok(r.scrollWidth <= r.clientWidth + 2, `容器横向溢出: ${JSON.stringify(r)}`); return r;
}
async function fullPage() {
  const data = await geometry(); assert.ok(data.document.width <= data.viewport.width + 1, `全页横向溢出: ${JSON.stringify(data)}`); return data;
}
async function dialogReachability() {
  const dialog = page.getByRole('dialog').last(); const bounds = await inside(dialog);
  const scrolls = await dialog.evaluate(el => [...el.querySelectorAll('.modal-body,.settings-body,.command-list,.approval-detail')].map(node => {
    node.scrollTop = node.scrollHeight; const r = node.getBoundingClientRect();
    return { className: node.className, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, scrollTop: node.scrollTop, overflowY: getComputedStyle(node).overflowY, top: r.top, bottom: r.bottom };
  }));
  const problems = [];
  for (const node of scrolls) {
    if (node.scrollWidth > node.clientWidth + 2) problems.push(`正文横向溢出: ${JSON.stringify(node)}`);
    if (node.scrollHeight > node.clientHeight + 2) {
      if (!['auto', 'scroll'].includes(node.overflowY)) problems.push(`正文无法内部滚动: ${JSON.stringify(node)}`);
      if (node.scrollTop + node.clientHeight < node.scrollHeight - 2) problems.push(`正文底部不可达: ${JSON.stringify(node)}`);
    }
  }
  const foot = dialog.locator('.modal-foot button, .mm-actions button');
  const buttons = [];
  for (const button of await foot.all()) {
    if (!await button.isVisible()) continue;
    await button.scrollIntoViewIfNeeded();
    buttons.push({ text: await button.innerText(), bounds: await inside(button) });
    if (!await button.isDisabled()) {
      await button.focus();
      assert.equal(await button.evaluate(el => document.activeElement === el), true, '底部按钮可以真实聚焦');
    }
  }
  const evidence = { bounds, scrolls, buttons, problems }; report.checks.at(-1).observed = evidence;
  try { await fullPage(); } catch (error) { problems.push(error.message); }
  assert.deepEqual(problems, [], '弹窗正文滚动、横向布局与底部操作边界'); return evidence;
}
const tabs = ['通用', '模型', '用量', '帮助与诊断', '关于', '多模态与生成', 'Agent 与 Skills', '代码智能', 'MCP Servers', '联网搜索', '快捷键'];
const menus = [
  ['account', '打开 ModelGhost 账户菜单', '.account-menu'], ['branch', '管理 Git 分支', '.branch-menu'],
  ['session', '更多会话操作', '.session-menu'], ['workspace', '选择本次会话的项目文件夹', '.workspace-menu'],
  ['add', '添加内容', '.composer-add-panel'], ['exec', /^执行方式：/, '.exec-dropdown'], ['model', /^模型：/, '.model-dropdown'],
];

async function contextTests() {
  await control('打开对话用量');
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.locator('select').count(), 0);
  assert.equal(await dialog.locator('.ctx-presets button').count(), 6);
  const input = dialog.getByRole('textbox', { name: '对话上限数值' });
  const original = (await read()).ctxMax;
  const presetValues = [32000, 64000, 128000, 200000, 256000, 1000000];
  for (let n = 0; n < presetValues.length; n++) { await dialog.locator('.ctx-presets button').nth(n).click(); assert.equal(await input.inputValue(), String(presetValues[n])); assert.equal((await read()).ctxMax, original); }
  await input.fill('258400'); await dialog.getByRole('button', { name: '保存对话上限', exact: true }).click();
  assert.equal((await read()).ctxMax, 258400);
  await control('打开对话用量'); assert.equal(await input.inputValue(), '258400');
  await input.fill('333333'); await dialog.getByRole('button', { name: '取消修改', exact: true }).click(); assert.equal((await read()).ctxMax, 258400);
  const invalid = [];
  for (const value of ['999', '258400.5', 'abc', '2000001']) {
    await control('打开对话用量'); await input.fill(value); await dialog.getByRole('button', { name: '保存对话上限', exact: true }).click();
    assert.equal(await dialog.count(), 1); assert.equal((await read()).ctxMax, 258400); invalid.push(value);
  }
  await input.fill('262144'); await dialog.getByRole('button', { name: '保存对话上限', exact: true }).click(); assert.equal((await read()).ctxMax, 262144);
  await control('打开对话用量'); assert.equal(await input.inputValue(), '262144'); await dialog.getByRole('button', { name: '取消修改', exact: true }).click();
  const prefs = (await read()).storage['codeghost.prefs.v1']; assert.equal(prefs.ctxMax, 262144);
  return { original, saved: [258400, 262144], rejected: invalid, persistentCtxMax: prefs.ctxMax };
}
async function selectContract() {
  await control('打开 select'); const combo = page.getByRole('combobox', { name: '长列表标签', exact: true });
  assert.match(await combo.innerText(), /Alpha03/); await page.getByRole('button', { name: '使用 ref 聚焦' }).click();
  assert.equal((await read()).refFocused, true); await page.getByText('长列表标签', { exact: true }).click(); assert.equal(await combo.evaluate(el => el === document.activeElement), true);
  await combo.press('End'); const list = page.locator('.bounded-select-list'); assert.equal(await list.getByRole('option').count(), 30); await inside(list);
  const activeVisible = async () => {
    const r = await list.evaluate(el => { const active = el.querySelector('[data-active=true]'); const a = active.getBoundingClientRect(), b = el.getBoundingClientRect(); return { index: Number(active.dataset.optionIndex), top: a.top, bottom: a.bottom, listTop: b.top, listBottom: b.bottom, scrollTop: el.scrollTop }; });
    assert.ok(r.top >= r.listTop - 1 && r.bottom <= r.listBottom + 1, JSON.stringify(r)); return r;
  };
  const end = await activeVisible(); assert.equal(end.index, 29); await combo.press('Enter'); assert.equal((await read()).selected, 'v29');
  await combo.press('Home'); assert.equal((await activeVisible()).index, 0); await combo.press('Enter'); assert.equal((await read()).selected, 'v00');
  await combo.press('Home');
  await list.waitFor({ state: 'visible' });
  await page.locator('.chat-scroll').evaluate(element => element.dispatchEvent(new Event('scroll')));
  await settle();
  assert.equal(await list.count(), 1, '无关对话区域滚动不能关闭正在操作的选择器');
  await page.evaluate(() => document.dispatchEvent(new Event('scroll')));
  await list.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('dialog').count(), 1, '页面祖先滚动关闭列表，但不能关闭弹窗');
  await combo.click(); const disabled = list.locator('[data-option-index="4"]'); assert.equal(await disabled.getAttribute('aria-disabled'), 'true');
  await disabled.dispatchEvent('click'); assert.equal((await read()).selected, 'v00'); assert.equal(await list.count(), 1);
  await combo.press('Home'); for (let n = 0; n < 4; n++) await combo.press('ArrowDown'); assert.equal((await activeVisible()).index, 5);
  await combo.press('Escape'); assert.equal(await list.count(), 0); assert.equal(await page.getByRole('dialog').count(), 1);
  await combo.press('z'); assert.equal((await activeVisible()).index, 20); await combo.press('Enter'); assert.equal((await read()).selected, 'v20');
  await combo.click(); await combo.press('Tab'); assert.equal(await list.count(), 0); assert.equal(await page.locator('#ref-focus').evaluate(el => el === document.activeElement), true);
  const off = page.getByRole('combobox', { name: '整体禁用' }); assert.equal(await off.isDisabled(), true);
  await combo.press('Escape'); assert.equal(await page.getByRole('dialog').count(), 0, '列表已关闭后 Esc 才关闭真实焦点管理弹窗'); return { optionCount: 30, end, disabledSkipped: 4, typeahead: 'v20', defaultValue: 'v03', refFocus: true, escapePreservesDialog: true, tabMovesFocus: true };
}
async function expandDetails(root) {
  for (let pass = 0; pass < 2; pass++) for (const summary of await root.locator('details:not([open]) > summary').all()) {
    if (await summary.isVisible()) { await summary.click(); await settle(); }
  }
}
async function chooseKey(combo, key = 'End') {
  await combo.scrollIntoViewIfNeeded(); await combo.focus(); await settle(); await combo.press(key); await page.locator('.bounded-select-list').waitFor(); await combo.press('Enter'); await settle();
}
async function chooseIndex(combo, index) {
  await combo.focus(); await settle(); await combo.press('Home');
  const options = page.locator('.bounded-select-list [role=option]:not([aria-disabled=true])'); await options.first().waitFor();
  const indexes = await options.evaluateAll(els => els.map(el => Number(el.dataset.optionIndex)));
  const steps = indexes.indexOf(index); assert.ok(steps >= 0, '目标选项必须存在且启用');
  for (let n = 0; n < steps; n++) await combo.press('ArrowDown'); await combo.press('Enter'); await settle();
}
async function settingsSelects(tab, verifyStore) {
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.locator('select').count(), 0, '设置页不能回退到原生 select');
  const count = await dialog.getByRole('combobox').count(); const entries = [];
  for (let n = 0; n < count; n++) {
    const combo = dialog.getByRole('combobox').nth(n);
    const name = await combo.getAttribute('aria-label') || await combo.getAttribute('id') || `${tab}-${n}`;
    report.checks.at(-1).selector = { tab, index: n, name };
    if (await combo.isDisabled() && ['生成币种', '生成计价单位'].includes(name)) await dialog.getByRole('spinbutton', { name: '生成单价', exact: true }).fill('0.1');
    if (await combo.isDisabled()) { entries.push({ name, disabled: true }); continue; }
    await combo.scrollIntoViewIfNeeded(); await combo.focus(); await settle(); await combo.press('Home'); const list = page.locator('.bounded-select-list');
    await list.waitFor({ state: 'visible' }); const texts = await list.getByRole('option').allTextContents(); assert.ok(texts.length > 0);
    const expectedCounts = { '任务执行轮次': 6, 'Agent 模型供应商': (await read()).configuredProviders + 1, 'Agent 模型': 31, 'Hook 类型': 5, 'Hook 事件': 10, 'Hook 失败策略': 2, 'Hook 请求方法': 3, 'Hook MCP Server': 4, 'MCP 传输方式': 3, '已保存生成端点': 4, '生成种类': 6, '生成请求形态': 9, '生成币种': 2, '生成计价单位': 3, '增强模式': 3, '统计范围': 3, '用量分组': 4, 'capability-model': 30, 'capability-vision': 3, 'capability-tools': 3, 'capability-audioInput': 3 };
    if (expectedCounts[name]) assert.equal(texts.length, expectedCounts[name], `合成动态选项或原有静态选项应完整: ${name}`);
    const key = `${tab}/${n}/${name}`;
    if (!baseline.has(key)) baseline.set(key, texts); else assert.deepEqual(texts, baseline.get(key), `选项完整性: ${key}`);
    await inside(list);
    const selected = list.locator('[aria-selected=true]');
    const selectedIndex = await selected.count() ? Number(await selected.getAttribute('data-option-index')) : -1;
    const entry = { name, optionCount: texts.length, optionsSha256: sha(JSON.stringify(texts)) };
    const draftOrPreview = ['查看来源项目', '知识分类'].includes(name);
    if (verifyStore && !draftOrPreview && ['通用', 'Agent 与 Skills', 'MCP Servers'].includes(tab) && texts.length > 1) {
      const beforeState = await read();
      const alternative = await list.locator('[role=option]:not([aria-disabled=true])').evaluateAll((els, old) => els.find(el => Number(el.dataset.optionIndex) !== old)?.dataset.optionIndex, selectedIndex);
      assert.ok(alternative !== undefined);
      entry.chosenLabel = await list.locator(`[data-option-index="${alternative}"]`).innerText();
      await chooseIndex(combo, Number(alternative));
      const afterState = await read();
      const normalizeStore = value => JSON.stringify(value, (key, item) => ['updatedAt', 'sampledAtMs'].includes(key) ? undefined : item);
      assert.notEqual(normalizeStore(afterState.storage), normalizeStore(beforeState.storage), `选择后真实存储必须改变: ${name}`);
      entry.realStoreChanged = true;
      await chooseIndex(combo, selectedIndex);
      assert.ok((await combo.innerText()).includes(texts[selectedIndex].trim()), `原选项应仍可选择: ${name}`);
      entry.restoredOriginalOption = true;
    } else if (selectedIndex >= 0) {
      const alternatives = await list.locator('[role=option]:not([aria-disabled=true])').evaluateAll(els => els.map(el => Number(el.dataset.optionIndex)));
      const other = alternatives.find(index => index !== selectedIndex);
      const beforeDraft = name === '知识分类' ? await read() : null;
      const nativeCalls = await page.evaluate(() => window.__boundaryBackend.calls.length);
      if (other !== undefined) {
        await chooseIndex(combo, other);
        assert.ok((await combo.innerText()).includes(texts[other].trim()), `选择器应呈现新选项: ${name}`);
        entry.alternativeSelected = true;
        if (beforeDraft) {
          const afterDraft = await read();
          assert.notEqual(afterDraft.knowledgeDraft.draft.category, beforeDraft.knowledgeDraft.draft.category);
          assert.equal(afterDraft.knowledgeDraft.dirty, true);
          assert.deepEqual(afterDraft.storage, beforeDraft.storage, '知识分类只更新未保存草稿，不能偷偷写配置');
          assert.equal(await page.evaluate(() => window.__boundaryBackend.calls.length), nativeCalls, '未确认保存不能写项目文件');
          entry.realDraftChanged = true;
        }
      }
      await chooseIndex(combo, selectedIndex);
      if (beforeDraft) {
        assert.equal((await read()).knowledgeDraft.draft.category, beforeDraft.knowledgeDraft.draft.category);
        entry.originalDraftCategoryRestored = true;
      }
      entry.stateScope = ['用量', '模型中心高级', '多模态与生成'].includes(tab) ? '真实组件本地状态；持久化项由专项保存读回检查' : '真实组件受控值';
    } else await combo.press('Escape');
    await combo.focus(); await settle(); await combo.press('Home'); await combo.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 1, 'Escape 先关闭列表并保留真实设置弹窗');
    assert.equal(await page.locator('.bounded-select-list').count(), 0);
    entries.push(entry);
  }
  if (verifyStore && tab === 'Agent 与 Skills') {
    for (const [name, expected, field] of [['任务执行轮次', 200, 'executionRoundBudget'], ['输出风格', null, 'outputStyleId']]) {
      const combo = dialog.getByRole('combobox', { name, exact: true }); await combo.scrollIntoViewIfNeeded(); await combo.focus(); await settle(); await combo.press('End');
      const label = await page.locator('.bounded-select-list [data-active=true]').innerText(); await combo.press('Enter');
      const saved = (await read()).agent[field]; assert.ok(saved !== undefined && saved !== null); if (expected === null) assert.ok(String(saved).length > 0); else assert.equal(saved, expected);
      entries.push({ name, selectedLabel: label, storeField: field, saved });
    }
    // 切到末个事件和失败策略，重新打开产品配置并读回，而非仅检查按钮文字。
    const events = dialog.getByRole('combobox', { name: 'Hook 事件', exact: true }); await events.first().scrollIntoViewIfNeeded(); await events.first().focus(); await settle(); await events.first().press('End'); await events.first().press('Enter');
    assert.equal((await read()).agent.hooks[0].event, 'session_end');
    const policy = dialog.getByRole('combobox', { name: 'Hook 失败策略', exact: true }); await policy.first().scrollIntoViewIfNeeded(); await policy.first().focus(); await settle(); await policy.first().press('End'); await policy.first().press('Enter'); assert.equal((await read()).agent.hooks[0].failurePolicy, 'block');
  }
  return entries;
}
async function generationStore() {
  await control('打开设置'); await page.locator('.settings-tabs button').filter({ hasText: /^多模态与生成$/ }).click();
  const dialog = page.getByRole('dialog');
  const presets = dialog.getByRole('combobox', { name: '生成端点预设', exact: true }); await chooseKey(presets, 'Home');
  const kinds = dialog.getByRole('combobox', { name: '生成种类', exact: true }); await chooseKey(kinds, 'Home');
  await kinds.press('ArrowDown'); await kinds.press('ArrowDown'); await kinds.press('Enter');
  // image-edit 是从 image 起向下的第一个启用项；用 UI 选择后保存并从真实 registry 读回。
  const shape = dialog.getByRole('combobox', { name: '生成请求形态', exact: true }); await chooseKey(shape, 'Home');
  await dialog.getByRole('textbox', { name: '生成端点ID', exact: true }).fill('fixture-generation-save');
  await dialog.getByRole('textbox', { name: '生成端点地址', exact: true }).fill('https://fixture.invalid/v1');
  await dialog.getByRole('spinbutton', { name: '生成单价', exact: true }).fill('0.1');
  await chooseKey(dialog.getByRole('combobox', { name: '生成币种', exact: true }));
  await chooseKey(dialog.getByRole('combobox', { name: '生成计价单位', exact: true }));
  const save = dialog.locator('button').filter({ hasText: /^保存配置与密钥$/ }); await save.click(); await settle();
  const saved = (await read()).generation.find(item => item.id === 'fixture-generation-save'); assert.ok(saved, '真实生成 registry 必须读到 UI 保存的端点');
  assert.equal(saved.kind, 'image-edit'); assert.equal(saved.shape, 'openai-images'); assert.equal(saved.pricing.currency, 'USD'); assert.equal(saved.pricing.unit, 'second');
  return { id: saved.id, kind: saved.kind, shape: saved.shape, pricing: saved.pricing, paidRequests: 0 };
}
async function modelAdvanced() {
  await control('打开模型中心'); const dialog = page.getByRole('dialog'); await expandDetails(dialog);
  const routing = dialog.getByRole('button', { name: '配置模型路由', exact: true }); await routing.click();
  const routeMode = dialog.getByRole('combobox', { name: '模型路由模式', exact: true }); await chooseKey(routeMode);
  await expandDetails(dialog);
  const inventory = await settingsSelects('模型中心高级', false);
  await chooseKey(dialog.locator('#cheap-model-route'));
  const fields = dialog.locator('.mm-routing-body .field').filter({ has: page.getByRole('combobox') });
  for (const field of await fields.all()) {
    const text = await field.innerText(); if (text.includes('架构与设计模型') || text.includes('编码与验证模型')) await chooseKey(field.getByRole('combobox'));
  }
  await dialog.getByRole('button', { name: '保存路由策略', exact: true }).click(); await settle();
  const route = (await read()).storage['codeghost.model-routing.v1']; assert.equal(route.strategy, 'architect-executor'); assert.ok(route.cheapModel?.model.includes('fixture-model-29'));
  await chooseKey(dialog.locator('#model-protocol'));
  await chooseKey(dialog.locator('#capability-vision'));
  await dialog.getByRole('textbox', { name: 'API Key', exact: true }).fill('fixture-only-not-a-secret');
  await dialog.getByRole('button', { name: '保存配置', exact: true }).click(); await settle();
  const provider = (await read()).providers.anthropic; assert.equal(provider.protocol, 'responses');
  assert.equal(provider.modelCapabilities[provider.models[0]].vision, false);
  const reachability = await dialogReachability(); await capture(`models-advanced-${current.theme}-${current.width}`);
  return { inventory, reachability, protocol: provider.protocol, capabilitiesSaved: true, strategy: route.strategy, cheapModel: route.cheapModel, credentialBackend: '合成凭据内存替身；未访问系统凭据库' };
}
async function autocomplete(scene) {
  await page.mouse.move(0, 0); await control(`打开 ${scene}`); const popup = page.locator('.reference-autocomplete');
  await popup.locator('.autocomplete-item').first().waitFor(); const count = await popup.locator('.autocomplete-item').count(); assert.ok(count >= 12);
  const initial = await inside(popup);
  for (let n = 1; n < count; n++) await page.keyboard.press('ArrowDown'); await settle();
  const visible = await popup.evaluate(el => { const a = el.querySelector('.selected').getBoundingClientRect(), b = el.querySelector('.autocomplete-list').getBoundingClientRect(); return { top: a.top, bottom: a.bottom, listTop: b.top, listBottom: b.bottom, scrollTop: el.querySelector('.autocomplete-list').scrollTop }; });
  assert.ok(visible.top >= visible.listTop - 1 && visible.bottom <= visible.listBottom + 1 && visible.scrollTop > 0, JSON.stringify(visible));
  await control('移动浮层锚点'); const moved = await inside(popup); assert.ok(Math.abs(initial.left - moved.left) > 1 || Math.abs(initial.top - moved.top) > 1, '锚点改变后浮层位置必须更新');
  await page.locator('#autocomplete-input').evaluate(el => { el.style.left = '40px'; el.style.top = '140px'; window.dispatchEvent(new Event('resize')); });
  const followed = await inside(popup); const popupWidth = await popup.evaluate(el => el.getBoundingClientRect().width); const expectedLeft = Math.max(8, Math.min(40, current.width - popupWidth - 8)); assert.ok(Math.abs(followed.left - expectedLeft) < 3, '输入框布局改变后浮层应跟随锚点并按视口夹紧');
  const size = page.viewportSize(); await page.setViewportSize({ width: Math.max(320, size.width - 40), height: Math.max(300, size.height - 40) }); await inside(popup); await page.setViewportSize(size); await settle();
  await page.keyboard.press('Enter'); assert.equal(await popup.count(), 0); const selected = (await read()).selected; assert.ok(selected.includes(scene === 'reference' ? 'fixture-19' : 'fixture-11')); return { count, initial, moved, visible, selected };
}
async function palette() {
  await control('重置界面'); await page.getByRole('button', { name: '打开命令面板', exact: true }).click();
  const input = page.getByRole('textbox', { name: '搜索命令' }); const rows = page.locator('.command-item'); await rows.last().waitFor();
  await page.waitForFunction(() => document.querySelector('.command-list')?.getAttribute('aria-busy') === 'false');
  const count = await rows.count(); for (let n = 0; n < count + 2; n++) await input.press('ArrowDown'); await settle();
  const observed = await page.locator('.command-list').evaluate(el => { const active = el.querySelector('.active'), a = active.getBoundingClientRect(), b = el.getBoundingClientRect(); return { selectedLast: active === el.querySelector('.command-item:last-child'), top: a.top, bottom: a.bottom, listTop: b.top, listBottom: b.bottom, scrollTop: el.scrollTop }; });
  assert.ok(observed.selectedLast && observed.scrollTop > 0 && observed.top >= observed.listTop - 1 && observed.bottom <= observed.listBottom + 1, JSON.stringify(observed));
  await inside(page.getByRole('dialog')); await capture(`palette-${current.theme}-${current.width}`); await input.press('Escape'); return { count, ...observed };
}
async function chatAgentSelect() {
  await control('重置界面');
  const options = page.getByRole('button', { name: '任务设置', exact: true });
  assert.equal(await options.count(), 0);
  const combo = page.getByRole('combobox', { name: '选择自定义 Agent', exact: true });
  assert.equal(await combo.isVisible(), true, 'Agent控件直接可用，无需展开');
  await combo.focus(); await settle();
  await combo.press('End'); const list = page.locator('.bounded-select-list'); assert.equal(await list.getByRole('option').count(), 4); await inside(list);
  await combo.press('Enter'); await settle(); const state = await read(); assert.equal(state.sessionAgentId, 'fixture-agent-2');
  const model = state.agent.customAgents.find(item => item.id === state.sessionAgentId)?.model; if (model) assert.equal(state.model, model);
  await chooseKey(combo, 'Home'); assert.equal((await read()).sessionAgentId, undefined);
  assert.equal(await combo.isVisible(), true, '完成选择后Agent控件仍直接可用');
  return { optionCount: 4, savedSessionAgentId: state.sessionAgentId, modelApplied: Boolean(model) };
}
async function companionSelect() {
  await control('打开 companion');
  const expand = page.getByRole('button', { name: '展开编码精灵', exact: true }); if (await expand.isVisible()) await expand.click();
  await page.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
  await page.getByRole('button', { name: '预览精灵动作', exact: true }).click();
  const combo = page.getByRole('combobox', { name: '选择精灵预览动作', exact: true }); await combo.scrollIntoViewIfNeeded(); await combo.focus(); await settle(); await combo.press('End');
  const list = page.locator('.bounded-select-list'); await list.waitFor({ state: 'visible' }); const texts = await list.getByRole('option').allTextContents(); assert.ok(texts.length >= 5); await inside(list);
  const last = texts.at(-1).trim(); await combo.press('Enter'); assert.ok((await combo.innerText()).includes(last));
  const phase = await page.locator('.coding-companion').getAttribute('data-phase'); assert.ok(phase);
  await combo.press('Home'); await combo.press('Escape'); assert.equal(await combo.count(), 1, 'Esc 先关列表并保留预览');
  return { optionCount: texts.length, phase, stateScope: '组件预览状态，不持久化动作选择' };
}
async function pasteSelects() {
  await control('打开 paste'); await page.getByRole('button', { name: '识别并连接', exact: true }).click();
  await page.getByRole('button', { name: '换一个写代码模型', exact: true }).click();
  const coding = page.getByRole('combobox', { name: '选择写代码模型', exact: true }); await coding.scrollIntoViewIfNeeded(); await coding.focus(); await settle(); await coding.press('End');
  const list = page.locator('.bounded-select-list'); await list.waitFor({ state: 'visible' }); assert.equal(await list.getByRole('option').count(), 30); await inside(list);
  const last = (await list.getByRole('option').last().innerText()).trim(); await coding.press('Enter');
  await page.getByRole('button', { name: '测试这个模型', exact: true }).click();
  await page.getByRole('button', { name: '更换日常只读模型', exact: true }).click();
  const economy = page.getByRole('combobox', { name: '选择日常只读模型', exact: true }); await economy.scrollIntoViewIfNeeded(); await economy.focus(); await settle(); await economy.press('End'); await list.waitFor({ state: 'visible' }); assert.equal(await list.getByRole('option').count(), 31); await inside(list); await economy.press('Enter');
  await page.getByRole('button', { name: '确认日常模型', exact: true }).click(); await page.getByRole('button', { name: '开始使用', exact: true }).click();
  await page.waitForFunction(model => window.__boundariesRead().model === model, last); const state = await read();
  assert.equal(state.storage['codeghost.model-routing.v1'].cheapModel.model, last);
  return { codingOptions: 30, economyOptions: 31, savedModel: last, realStoreReadback: true, externalBusinessTested: false };
}
async function menuCase(name, trigger, selector) {
  await control('重置界面'); const button = page.getByRole('button', { name: trigger, exact: typeof trigger === 'string' }).first();
  if (name === 'branch' && !await button.isVisible()) {
    await page.getByRole('button', { name: '展开会话侧栏', exact: true }).click(); await settle();
  }
  report.checks.at(-1).stage = 'normal';
  await button.click(); const menu = page.locator(selector); await menu.waitFor({ state: 'visible' }); const normal = await inside(menu);
  await capture(`menu-${name}-${current.theme}-${current.width}`);
  report.checks.at(-1).stage = 'resize';
  const dimensions = page.viewportSize(); await page.setViewportSize({ width: Math.max(320, dimensions.width - 30), height: Math.max(300, dimensions.height - 40) }); const resized = await inside(menu);
  await page.setViewportSize(dimensions); await settle();
  const evidence = { normal, resized, edges: [] }; report.checks.at(-1).observed = evidence;
  const anchorStyle = await menu.evaluate(el => el.parentElement.getAttribute('style'));
  for (const edge of ['top-left', 'bottom-right']) {
    report.checks.at(-1).stage = edge;
    await menu.evaluate((el, edge) => { const anchor = el.parentElement; const r = anchor.getBoundingClientRect(); const x = edge === 'top-left' ? 8 : Math.max(8, innerWidth - r.width - 8); const y = edge === 'top-left' ? 8 : Math.max(8, innerHeight - r.height - 8); anchor.style.transform = `translate(${x - r.left}px, ${y - r.top}px)`; window.dispatchEvent(new Event('resize')); }, edge);
    evidence.edges.push({ edge, bounds: await inside(menu) });
    await menu.evaluate((el, style) => { if (style === null) el.parentElement.removeAttribute('style'); else el.parentElement.setAttribute('style', style); window.dispatchEvent(new Event('resize')); }, anchorStyle);
  }
  report.checks.at(-1).stage = 'zoom-2';
  await page.locator('#app').evaluate(el => el.style.zoom = '2'); await page.evaluate(() => window.dispatchEvent(new Event('resize'))); await settle();
  const zoomed = await inside(menu); evidence.zoomed = zoomed;
  await page.locator('#app').evaluate(el => el.style.zoom = ''); await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await control('重置界面'); return evidence;
}
async function matrix(theme, width, height) {
  current = { theme, width, height }; await page.setViewportSize({ width, height });
  await page.goto(`${origin}/ui-boundaries.html`, { waitUntil: 'networkidle' }); await page.locator('#app[data-fixture-ready=true]').waitFor(); await control(theme);
  report.themeColors ??= {}; report.themeColors[theme] = await page.locator('#app').evaluate(el => ({ color: getComputedStyle(el).color, canvas: getComputedStyle(el).getPropertyValue('--canvas') }));
  await check('full-page', fullPage);
  for (const [label, id] of [['打开对话用量', 'context'], ['打开模型中心', 'models'], ['打开 approval', 'approval'], ['打开 fallback', 'fallback']]) {
    await check(`dialog-${id}`, async () => { await control(label); const data = await dialogReachability(); await capture(`${theme}-${width}-dialog-${id}`); return data; });
    await control('重置界面');
  }
  await control('打开设置');
  for (const tab of tabs) {
    const button = page.locator('.settings-tabs button').filter({ hasText: new RegExp(`^${tab}$`) }); await button.click(); await expandDetails(page.getByRole('dialog'));
    if (tab === '多模态与生成') await page.getByRole('spinbutton', { name: '生成单价', exact: true }).fill('0.1');
    await check(`settings-layout-${tab}`, async () => { const reachability = await dialogReachability(); await capture(`${theme}-${width}-settings-${tabs.indexOf(tab)}`); return reachability; });
    await check(`settings-selects-${tab}`, () => settingsSelects(tab, width === 1280));
  }
  await control('重置界面');
  await check('model-advanced-selects-store', modelAdvanced); await control('重置界面');
  if (width === 1280) { await check('generation-selects-store', generationStore); await control('重置界面'); }
  await check('context-persistence-validation', contextTests); await control('重置界面');
  await check('bounded-select-contract', selectContract); await control('重置界面');
  await check('chat-agent-select-store', chatAgentSelect); await control('重置界面');
  await check('companion-preview-select', companionSelect); await control('重置界面');
  await check('paste-model-selects-store', pasteSelects); await control('重置界面');
  for (const args of menus) await check(`menu-${args[0]}`, () => menuCase(...args));
  for (const [item, label] of [['复制到隔离 Worktree', 'worktree-create'], ['管理 Git Worktree', 'worktree-manager']]) {
    await check(`dialog-${label}`, async () => { await control('重置界面'); await page.getByRole('button', { name: '更多会话操作', exact: true }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); const data = await dialogReachability(); await capture(`${theme}-${width}-${label}`); return data; });
  }
  await control('重置界面');
  await check('reference-keyboard-layout', () => autocomplete('reference')); await control('重置界面');
  await check('slash-keyboard-layout', () => autocomplete('slash')); await control('重置界面');
  await check('palette-bottom-keyboard', palette);
  report.backend.push({ ...current, ...await page.evaluate(() => window.__boundaryBackend) });
}

// 所有 Tauri 模块在 Vite resolve 阶段替换，浏览器不能接触实际 IPC。
const nativeModule = `
const record = (command, blocked = false) => { window.__boundaryBackend[blocked ? 'blocked' : 'calls'].push(command); };
export const isTauri = () => false;
export class Channel { onmessage = () => {}; toJSON() { return 'fixture-channel'; } }
const resources = { cpuPercent: 0, gpuPercent: null, systemMemoryUsedBytes: 1024, systemMemoryTotalBytes: 17179869184, processMemoryBytes: 1024, agentMemoryLimitBytes: 4294967296, memoryLimitSupported: false, sampledAtMs: 0 };
export async function invoke(command) {
 record(command);
 if (['get_system_resources','set_agent_memory_limit'].includes(command)) return resources;
 if (['list_project_skills','list_mcp_servers','mcp_list_servers','mcp_list_tools','list_mcp_tools','list_processes'].includes(command)) return [];
 if (command === 'git_list_branches') return { success: true, data: Array.from({length: 30}, (_, n) => ({ name: n ? 'fixture-branch-' + n + '-long-name-'.repeat(12) : 'main', current: !n, remote: false, upstream: '', last_commit: 'fixture' })) };
 if (command === 'git_list_worktrees') return { success: true, data: Array.from({length: 12}, (_, n) => ({ path: 'D:/fixture/worktree-' + n + '/long-name-'.repeat(8), branch: 'fixture-branch-' + n, head: 'fixture', bare: false, locked: false, prunable: false })) };
 if (command === 'search_files' || command === 'list_directory_files') return Array.from({length:20}, (_,n) => ({ path: 'D:/fixture/project/fixture-' + n + '.tsx', relative_path: 'src/fixture-' + n + '.tsx', file_name: 'fixture-' + n + '-long-name-'.repeat(10) + '.tsx', is_dir: false, size: 12 }));
 if (['set_workspace_root','get_workspace_info','authorize_workspace'].includes(command)) return { path: 'D:/fixture/project', name: '合成项目', branch: 'main', has_git: true };
 if (command === 'command_sandbox_status') return { available: false, enabled: false, reason: '合成浏览器后端', capability_note: '未测试原生执行', failure_policy: 'refuse' };
 if (command === 'refresh_workspace_index') return { workspace_path: 'D:/fixture/project', files: 20, symbols: 0, changed_files: 0, last_updated_ms: 0 };
 if (command === 'discover_model_catalog') return Array.from({length: 30}, (_, n) => ({ id: 'fixture-coder-' + String(n).padStart(2,'0') + '-' + 'long-name-'.repeat(12), capabilities: { tools: true } }));
 if (command === 'read_file' || command === 'read_text_file') throw new Error('合成文件不存在');
 record(command, true); throw new Error('浏览器验收阻断原生调用: ' + command);
}
export async function listen() { return () => {}; }
export async function emitTo() { throw new Error('验收禁止原生事件'); }
export async function open() { record('native-dialog-open', true); return null; }
export async function save() { record('native-dialog-save', true); return null; }
export async function fetch() { record('native-http', true); throw new Error('验收禁止 HTTP'); }
export async function getVersion() { return 'fixture'; }
export const getCurrentWindow = () => ({ onResized: async () => () => {}, onCloseRequested: async () => () => {}, isMaximized: async () => false, isMinimized: async () => false, isFullscreen: async () => false });
export const getCurrentWebview = () => ({ onDragDropEvent: async () => () => {} });
`;
async function htmlReport() {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const link = (file, label) => file ? `<a href="${encodeURIComponent(path.posix.basename(norm(file)))}">${esc(label)}</a>` : '';
  const cases = report.checks.filter(item => item.width);
  const matrix = [...new Set(cases.map(item => `${item.theme}/${item.width}×${item.height}`))].map(key => {
    const rows = cases.filter(item => `${item.theme}/${item.width}×${item.height}` === key);
    return `<tr><td>${esc(key)}</td><td>${rows.filter(item => item.status === 'passed').length}</td><td>${rows.filter(item => item.status === 'failed').length}</td></tr>`;
  }).join('');
  const failures = report.checks.filter(item => item.status === 'failed');
  const groups = [...new Set(failures.map(item => `${item.id}/${item.stage || 'default'}`))].map(key => {
    const rows = failures.filter(item => `${item.id}/${item.stage || 'default'}` === key);
    const first = rows[0]; return `<article><h3>${esc(key)} <small>${rows.length} 次</small></h3><p>${esc(rows.map(item => item.theme ? `${item.theme} ${item.width}×${item.height}` : '运行级检查').join(' · '))}</p><pre>${esc(first.error?.message)}</pre><p>${rows.slice(0, 3).map(item => `${link(item.screenshot?.path, `截图 ${item.theme} ${item.width}`)} ${link(item.dom?.path, 'DOM')}`).join(' · ')}</p></article>`;
  }).join('');
  const rows = report.checks.map(item => `<tr data-status="${esc(item.status)}"><td>${esc(item.status)}</td><td>${esc(item.theme || '运行级')}</td><td>${esc(item.width ? `${item.width}×${item.height}` : '—')}</td><td>${esc(item.id)}${item.stage ? `<br><small>${esc(item.stage)}</small>` : ''}</td><td><details><summary>测量与证据</summary><pre>${esc(JSON.stringify(item.error ? { error: item.error.message, observed: item.observed, selector: item.selector, layout: item.layout } : item.observed, null, 2))}</pre>${link(item.screenshot?.path, '失败截图')} ${link(item.dom?.path, '失败 DOM')}</details></td></tr>`).join('');
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CodeGhost 浏览器边界验收 ${esc(runId)}</title><style>
  :root{color-scheme:light}body{margin:0;background:#f3f5f8;color:#182235;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}main{max-width:1200px;margin:auto;padding:32px 22px}h1{font-size:28px}h2{margin-top:32px}h3{font-size:17px;margin:0}p{margin:8px 0}small{font-weight:400;color:#58677b}a{color:#075ac4}code,pre{font-family:Consolas,monospace;overflow-wrap:anywhere}pre{white-space:pre-wrap;font-size:12px;background:#f4f6fa;padding:12px;max-height:480px;overflow:auto}article,.summary{background:white;border:1px solid #dbe2eb;border-radius:10px;padding:18px;margin:14px 0}table{border-collapse:collapse;width:100%;background:white;font-size:13px}td,th{padding:10px;text-align:left;border:1px solid #dbe2eb;vertical-align:top}tr[data-status=failed]>td:first-child{color:#b3261e;font-weight:700}details{min-width:180px}summary{cursor:pointer}#results{overflow:auto}body.failures-only #results tr[data-status=passed]{display:none}.hash{word-break:break-all;font-size:12px}.bad{color:#b3261e}.good{color:#12744a}@media(max-width:600px){main{padding:16px 10px}h1{font-size:23px}td,th{padding:7px}}
  </style><main><p>CODEGHOST · 真实 Chrome · ${esc(report.mode)}</p><h1>界面边界浏览器验收</h1><div class="summary"><h2 class="${report.status === 'passed' ? 'good' : 'bad'}">${report.status === 'passed' ? '通过' : '未通过'} · ${report.counts.passed} 通过 / ${report.counts.failed} 失败</h2><p>${esc(report.scope)}</p><p>运行 ${esc(runId)}<br>${esc(report.startedAt)} → ${esc(report.finishedAt)}</p><p>类型检查退出码 ${esc(report.typecheck?.code)} · 绑定 ${Object.keys(report.sourceBefore?.files || {}).length} 个源码文件 · 前后变化 ${esc((report.sourceChanged || []).length)} 个</p><p class="hash">源码 SHA-256 ${esc(report.sourceSha256)}</p><p>临时上下文关闭：${esc(report.cleanup.contextClosed)} · 浏览器关闭：${esc(report.cleanup.browserClosed)} · Vite 关闭：${esc(report.cleanup.serverClosed)}</p><p>外网请求尝试 ${report.externalRequests.length}（全部阻断） · 实际原生调用 0 · 付费生成 0</p><p>${report.limitations.map(esc).join('<br>')}</p><p><a href="report.json">原始报告与全部源码哈希</a> · <a href="typecheck.log">类型检查日志</a> · <a href="fixture.tsx">本次 fixture</a> · <a href="script.mjs">本次运行脚本</a></p></div>
  <h2>主题与尺寸</h2><table><thead><tr><th>主题 / CSS 视口</th><th>通过</th><th>失败</th></tr></thead><tbody>${matrix}</tbody></table><h2>失败归并</h2><p>同一根因可影响多个尺寸与检查；数量不代表独立产品缺陷数。缩放项明确标为 zoom-2，使用 CSS zoom 模拟。</p>${groups || '<p>无失败。</p>'}${report.fatal ? `<pre>${esc(report.fatal.message)}</pre>` : ''}<h2>全部检查</h2><label><input type="checkbox" onchange="document.body.classList.toggle('failures-only',this.checked)"> 仅显示失败</label><div id="results"><table><thead><tr><th>结果</th><th>主题</th><th>视口</th><th>检查</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table></div></main></html>`;
  const file = `${dir}/report.html`; await writeFile(file, html); report.html = { path: file, sha256: sha(html) };
}
async function typecheck() {
  const config = { extends: norm(`${APP}/tsconfig.app.json`), compilerOptions: { incremental: false, composite: false, types: [norm(`${APP}/node_modules/vite/client`)], paths: { '@generated/version-history': [norm(VERSION_HISTORY)] } }, files: [norm(fixturePath)], include: [norm(`${APP}/src/**/*`)], exclude: [norm(`${APP}/src/__tests__/**`), norm(`${APP}/src/**/*.test.ts`), norm(`${APP}/src/**/*.test.tsx`)] };
  await writeFile(`${dir}/tsconfig.fixture.json`, JSON.stringify(config));
  const child = spawn(NODE, [`${APP}/node_modules/typescript/bin/tsc`, '--project', `${dir}/tsconfig.fixture.json`, '--noEmit', '--pretty', 'false'], { cwd: APP, windowsHide: true });
  let text = ''; child.stdout.on('data', data => { text += data; }); child.stderr.on('data', data => { text += data; });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  await writeFile(`${dir}/typecheck.log`, text); report.typecheck = { code, path: `${dir}/typecheck.log`, sha256: sha(text) }; assert.equal(code, 0, text.slice(0, 6000)); return report.typecheck;
}
try {
  before = await snapshot(); report.sourceBefore = before; report.sourceSha256 = sha(JSON.stringify(before.files));
  await writeFile(`${dir}/fixture.tsx`, await readFile(fixturePath)); await writeFile(`${dir}/script.mjs`, await readFile(scriptPath)); await flush();
  await check('explicit-test-environment', () => ({ ...report.environment, playwrightEntry: PLAYWRIGHT }));
  await check('fixture-and-product-typecheck', typecheck);
  const [{ createServer }, { default: react }, { chromium }] = await Promise.all([import(pathToFileURL(`${APP}/node_modules/vite/dist/node/index.js`).href), import(pathToFileURL(`${APP}/node_modules/@vitejs/plugin-react/dist/index.js`).href), import(PLAYWRIGHT)]);
  server = await createServer({ root: APP, configFile: false, cacheDir: `${dir}/vite-cache`, resolve: { alias: { '@generated/version-history': VERSION_HISTORY } }, plugins: [{ name: 'boundary-native-isolation', enforce: 'pre',
    resolveId(id) { if (id.startsWith('@tauri-apps/')) return '\0boundary-native'; },
    load(id) { if (id === '\0boundary-native') return nativeModule; },
    transform(code, id) {
      if (norm(id).endsWith('/api/developmentProbe.ts')) {
        const signature = "onUsage?: (usage: ChatResult['usage']) => void) {";
        assert.ok(code.includes(signature));
        return code.replace(signature, signature + "\n window.__boundaryBackend.calls.push('fixture-development-probe'); signal?.throwIfAborted(); const usage = { inputTokens: 0, outputTokens: 0 }; onUsage?.(usage); return { usage };");
      }
      if (norm(id).endsWith('/api/keyring.ts')) {
        const signature = 'export async function listConfiguredProviders(providerIds: string[]): Promise<string[]> {';
        assert.ok(code.includes(signature));
        return code.replace(signature, signature + "\n  return providerIds.filter(id => ['openai', 'anthropic', 'deepseek'].includes(id));")
          .replace('export async function getApiKey(providerId: string): Promise<string> {', 'export async function getApiKey(providerId: string): Promise<string> { return [\'openai\', \'anthropic\', \'deepseek\'].includes(providerId) ? \'fixture-only-not-a-secret\' : \'\';')
          .replace('export async function setApiKey(providerId: string, key: string): Promise<void> {', 'export async function setApiKey(providerId: string, key: string): Promise<void> { window.__boundaryBackend.calls.push(\'fixture-credential-save\'); return;');
      }
      if (norm(id).endsWith('/api/account.ts')) { const original = "return invoke<AccountProfile>('get_account_status');"; assert.ok(code.includes(original)); return code.replace(original, "return Promise.resolve({ loggedIn: true, name: '合成账号_长名称_'.repeat(15), email: 'fixture@example.invalid' });"); } },
    configureServer(vite) { vite.middlewares.use(async (req, res, next) => { if (req.url?.split('?')[0] !== '/ui-boundaries.html') return next(); try {
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await vite.transformIndexHtml('/ui-boundaries.html', '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>CodeGhost 边界验收</title></head><body><div id="root"></div><script type="module" src="/src/__tests__/ui-boundaries.browser.tsx"></script></body></html>'));
    } catch (error) { next(error); } }); } }, react()], server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null }, optimizeDeps: { include: ['react', 'react-dom/client', 'react-markdown', 'remark-gfm'] } });
  await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`; report.environment.origin = origin;
  report.isolation = { nativeModuleSha256: sha(nativeModule), accountTransform: 'getAccountStatus 返回合成已登录资料；listConfiguredProviders 仅返回三个合成供应商 ID；getApiKey/setApiKey 仅使用固定的合成占位值，不读取或保存实际密钥', fixtureControls: '仅 fixture 设置控件调用 DOM click；产品交互使用真实 Playwright 点击或键盘', probeBackend: 'discover_model_catalog 返回30个合成模型；编程验证 API 内存返回零用量合成结果，粘贴面板与证明/保存逻辑保持真实；不测试模型能力或外部业务', origin, storage: '每次运行新建临时 BrowserContext，未加载 storageState', actualNativeCalls: 0 };
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-proxy-server', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'] });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const request = route.request(); const url = new URL(request.url());
    if (url.origin === origin && request.method() === 'GET') return route.continue();
    report.externalRequests.push({ origin: url.origin, pathname: url.pathname, method: request.method(), disposition: 'blocked' }); return route.abort('blockedbyclient');
  });
  await context.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear(); window.__boundaryBackend = { calls: [], blocked: [] };
    const block = name => () => { window.__boundaryBackend.blocked.push(name); throw new Error('验收阻断: ' + name); };
    for (const name of ['open', 'alert', 'confirm', 'prompt', 'WebSocket', 'EventSource', 'RTCPeerConnection']) window[name] = block(name);
    navigator.sendBeacon = block('beacon');
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: false, get: () => undefined, set: block('tauri-internals') });
    Object.defineProperty(window, '__TAURI__', { configurable: false, get: () => undefined, set: block('tauri-global') });
  });
  page = await context.newPage(); page.setDefaultTimeout(2300); page.setDefaultNavigationTimeout(60000);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  page.on('pageerror', error => report.pageErrors.push({ ...current, message: error.message }));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push({ ...current, text: message.text().slice(0, 1000) }); });
  page.on('dialog', async dialog => { report.pageErrors.push({ ...current, message: '意外原生对话框' }); await dialog.dismiss(); });
  for (const theme of (pilot ? ['dark'] : ['dark', 'light', 'minimal'])) for (const [width, height] of (pilot ? [[1280, 800], [320, 600]] : [[1280, 800], [800, 600], [390, 700], [900, 380], [320, 600]])) {
    try { await matrix(theme, width, height); } catch (error) { await check('matrix-harness', () => { throw error; }); }
  }
  current = {};
  await check('real-theme-css', () => { assert.equal(new Set(Object.values(report.themeColors).map(color => color.canvas)).size, pilot ? 1 : 3); return report.themeColors; });
  await check('no-external-business', () => { assert.deepEqual(report.externalRequests, []); assert.deepEqual(report.pageErrors, []); return { actualExternalRequests: 0, actualNativeCalls: 0, fixtureBackendCommands: [...new Set(report.backend.flatMap(item => item.calls))], blockedCommands: [...new Set(report.backend.flatMap(item => item.blocked))] }; });
} catch (error) { report.fatal = { message: error.message, stack: error.stack }; }
finally {
  try {
    if (page && !page.isClosed()) {
      const coverage = (await page.coverage.stopJSCoverage()).filter(entry =>
        /\/src\/(components\/(KnowledgeSettings|MemoryTransferSettings|BoundedSelect)|api\/knowledgeEditor|lib\/selectScroll)\.tsx?(?:\?|$)/.test(entry.url));
      const content = JSON.stringify(coverage);
      await writeFile(`${dir}/javascript-coverage.json`, content);
      report.javascriptCoverage = { path: `${dir}/javascript-coverage.json`, sha256: sha(content), scripts: coverage.length,
        scope: '完整知识/记忆设置组件及其有界选择器、知识草稿调用方；未裁掉模块内未执行函数' };
    }
  } catch (error) { report.fatal ??= { message: `浏览器覆盖率保存失败: ${error.message}` }; }
  try { if (context) { await context.close(); report.cleanup.contextClosed = true; } } catch (error) { report.cleanup.contextError = error.message; }
  try { if (browser) { await browser.close(); report.cleanup.browserClosed = true; } } catch (error) { report.cleanup.browserError = error.message; }
  try { if (server) { await server.close(); report.cleanup.serverClosed = true; } } catch (error) { report.cleanup.serverError = error.message; }
  current = {};
  if (before) await check('source-unchanged', async () => {
    const after = await snapshot(); report.sourceAfter = after; const changed = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter(key => before.files[key] !== after.files[key]);
    report.sourceChanged = changed; assert.deepEqual(changed, [], '运行期间源码变化，本次失败，保留报告后重新完整运行'); assert.equal(after.head, before.head); return { files: Object.keys(after.files).length, sha256: sha(JSON.stringify(after.files)), changed };
  });
  report.finishedAt = new Date().toISOString(); report.counts = { passed: report.checks.filter(item => item.status === 'passed').length, failed: report.checks.filter(item => item.status === 'failed').length };
  report.status = !report.fatal && report.counts.failed === 0 && report.cleanup.browserClosed && report.cleanup.serverClosed ? 'passed' : 'failed';
  await htmlReport(); await flush(); console.log(JSON.stringify({ status: report.status, counts: report.counts, report: `${dir}/report.json`, html: report.html.path, fatal: report.fatal?.message })); process.exitCode = report.status === 'passed' ? 0 : 1;
}
