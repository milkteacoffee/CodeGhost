import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
const packagePath = process.env.CODEGHOST_PLAYWRIGHT_PACKAGE;
const modulePath = process.env.CODEGHOST_BROWSER_MODULE;
assert.ok(executable && (packagePath || modulePath), '请提供独立Chromium和已有Playwright运行时');
if (modulePath) assert.ok(path.isAbsolute(modulePath), 'Playwright模块必须使用显式绝对路径');
const base = process.env.CODEGHOST_PREVIEW_URL;
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidenceRoot = fileURLToPath(new URL('../../.dgb-local/memory-multiproject-20261029/browser/', import.meta.url));
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(path.join(evidenceRoot, 'attempt-'));
const { chromium } = modulePath ? await import(pathToFileURL(modulePath).href) : createRequire(packagePath)('playwright');
const browser = await chromium.launch({ executablePath: executable, headless: true });
const page = await browser.newPage();
await page.coverage.startJSCoverage({ resetOnNavigation: false });
const externalRequests = [];
await page.route('**/*', route => {
  if (new URL(route.request().url()).origin === new URL(base).origin) return route.continue();
  externalRequests.push(new URL(route.request().url()).origin);
  return route.abort();
});
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const results = [];
async function check(label, evaluate) {
  await page.evaluate(evaluate);
  results.push(label); console.log('PASS ' + label);
}
const button = name => page.getByRole('button', { name, exact: true });
const consent = () => page.locator('.memory-transfer-check').last().locator('input');
const targetConsent = () => page.locator('.memory-transfer-check').first().locator('input');
async function chooseImport() {
  await button('选择ZIP预览').click();
  await page.getByRole('heading', { name: '待导入备份' }).waitFor();
}
try {
  await page.goto(base);
  await page.locator('#chatInput').waitFor();
  await check('挂载真实设置组件，全部宿主与文件对话框为显式离线夹具', async () => {
    const source = await (await fetch('/src/components/MemoryTransferSettings.tsx')).text();
    const main = await (await fetch('/src/main.tsx')).text();
    const dependency = (text, part) => [...text.matchAll(/from "([^"]+)"/g)].map(match => match[1]).find(url => url.includes(part));
    const { default: react } = await import(dependency(source, '/react.js'));
    const { default: { createRoot } } = await import(dependency(main, '/react-dom_client.js'));
    const { AppProvider, useAppDispatch, useAppState } = await import('/src/store/store.tsx');
    const { MemoryTransferSettings } = await import('/src/components/MemoryTransferSettings.tsx');
    const { projectMemoryWorkspaceKey } = await import('/src/api/projectMemory.ts');
    const fixture = { disk: new Map(), docs: [], otherDocs: new Map(), calls: [], writes: 0, archive: '', workspace: 'D:/fixture/target' };
    fixture.knowledge = workspace => workspace === fixture.workspace ? fixture.docs : fixture.otherDocs.get(workspace) ?? [];
    const now = '2026-10-28T08:00:00Z';
    fixture.memory = id => ({ id, title: '界面迁移' + id, content: '用户明确保存的稳定结论。', enabled: true, createdAt: now, updatedAt: now, rev: 1 });
    fixture.disk.set('codeghost.user-memory.v1', JSON.stringify([{ ...fixture.memory('个人'), kind: 'preference' }]));
    fixture.disk.set('codeghost.project-memory.v1', JSON.stringify([{ ...fixture.memory('项目'), workspace: projectMemoryWorkspaceKey(fixture.workspace) }]));
    const revision = { sha256: 'fixture', modifiedNs: '1', workspaceIdentity: 'fixture', directoryIdentity: 'fixture', fileIdentity: 'fixture' };
    const doc = { path: '.codeghost/knowledge/fixture.md', title: '架构约定', category: 'decision', content: '先验证，再提交。', metadataInferred: false, revision };
    fixture.docs = [doc];
    const invoke = async (command, args) => {
      fixture.calls.push({ command, args });
      const key = args?.key;
      if (command === 'persistent_kv_get') return fixture.disk.get(key) ?? null;
      if (command === 'persistent_kv_set') { fixture.disk.set(key, args.value); return; }
      if (command === 'persistent_kv_remove') { fixture.disk.delete(key); return; }
      if (command === 'persistent_kv_list') return [...fixture.disk].map(([key, value]) => ({ key, value }));
      if (command === 'persistent_kv_compare_exchange') {
        const currentValue = fixture.disk.get(key) ?? null;
        if (currentValue !== args.expected) return { swapped: false, currentValue };
        fixture.disk.set(key, args.value); fixture.writes++; return { swapped: true, currentValue: args.value };
      }
      if (command === 'plugin:dialog|open') return args.options.directory ? fixture.nextDirectory : 'D:/fixture/backup.codeghost-memory.zip';
      if (command === 'plugin:dialog|save') return 'D:/fixture/backup.codeghost-memory.zip';
      if (command === 'export_memory_archive') { fixture.archive = args.content; return; }
      if (command === 'read_memory_archive') return fixture.archive;
      if (command === 'knowledge_operation') {
        const request = args.request;
        const documents = fixture.knowledge(args.workspacePath);
        if (request.operation === 'list') return { items: documents.map(({ content: _content, ...summary }) => summary), total: documents.length, returned: documents.length, omitted: 0, offset: 0, nextOffset: null, skipped: [], note: 'fixture' };
        if (request.operation === 'read') return structuredClone(documents.find(item => item.path === request.path));
        if (request.operation === 'prepare') return { path: doc.path };
        if (request.operation === 'create') {
          if (documents.length) throw Error('Fixture refuses overwrite');
          fixture.writes++; const saved = { ...doc, ...request.draft }; documents.push(saved);
          return { status: 'saved', document: structuredClone(saved) };
        }
      }
      throw Error('Fixture forbids ' + command);
    };
    window.__CODEGHOST_TEST__ = true;
    window.__TAURI_INTERNALS__ = { ...window.__TAURI_INTERNALS__, invoke };
    window.__TAURI__ = { core: { invoke } };
    const session = { id: 'fixture-anchor', title: '早期目标', model: 'offline', time: '', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: fixture.workspace,
      turnCount: 205, memory: { text: '不要丢失早期决策与未完成问题。', turnAt: 200, updatedAt: now, degraded: true }, messages: [{ t: 'user', text: '完整历史不会出现在此ZIP。' }] };
    function Fixture() {
      const dispatch = useAppDispatch(); const state = useAppState();
      react.useEffect(() => { fixture.dispatch = dispatch; dispatch({ type: 'SET', payload: { workspacePath: fixture.workspace, sessions: { work: [session] } } }); }, []);
      return react.createElement(MemoryTransferSettings, { key: state.workspacePath });
    }
    const host = document.createElement('div'); host.id = 'memory-transfer-fixture';
    host.style.cssText = 'position:fixed;inset:0;z-index:100000;background:var(--canvas);display:flex;justify-content:center;padding:12px;overflow:auto';
    document.querySelector('#app').append(host);
    fixture.root = createRoot(host);
    fixture.root.render(react.createElement(AppProvider, null, react.createElement('div', { className: 'modal modal-settings', style: { width: '100%', maxWidth: 900, margin: 0 } },
      react.createElement('div', { className: 'settings-content', style: { width: '100%', overflowY: 'auto', padding: 20 } }, react.createElement(Fixture)))));
    window.memoryTransferFixture = fixture;
  });
  await button('准备本机备份').waitFor();
  await button('准备本机备份').click();
  await page.getByRole('heading', { name: '待保存备份' }).waitFor();
  assert.equal(await button('保存ZIP备份').isDisabled(), true);
  await consent().check();
  await button('保存ZIP备份').click();
  await page.getByText('ZIP已保存到你选择的位置。', { exact: false }).waitFor();
  await check('导出必须确认范围，且不导出完整历史、原路径或配置', () => {
    const fixture = window.memoryTransferFixture;
    if (!fixture.archive || fixture.archive.includes(fixture.workspace) || fixture.archive.includes('完整历史不会出现在此ZIP。')) throw Error('导出边界不正确');
    if (fixture.calls.some(call => /get_api_key|provider_config|verify_api/.test(call.command))) throw Error('不应读取供应商');
  });
  await page.evaluate(() => {
    const fixture = window.memoryTransferFixture;
    fixture.docs = [];
    fixture.disk.set('codeghost.project-memory.v1', '[]');
    fixture.disk.set('codeghost.user-memory.v1', JSON.stringify(Array.from({ length: 48 }, (_, index) => ({ ...fixture.memory('已有' + index), kind: 'preference' }))));
    fixture.writes = 0;
  });
  await chooseImport();
  assert.equal(await page.locator('.memory-transfer-item').count(), 4);
  for (const checkbox of await page.locator('.memory-transfer-item input').all()) await checkbox.check();
  await targetConsent().check(); await consent().check();
  await button('确认导入所选4项').click();
  await page.getByText('个人记忆剩余0条容量', { exact: false }).waitFor();
  await check('超容量明确要求选择，零写入且不淘汰', () => {
    const fixture = window.memoryTransferFixture;
    if (fixture.writes !== 0 || JSON.parse(fixture.disk.get('codeghost.user-memory.v1')).length !== 48) throw Error('不应静默修改记忆');
  });
  await page.locator('.memory-transfer-item').first().locator('input').uncheck();
  await button('确认导入所选3项').click();
  await page.getByText('本次新增3项', { exact: false }).waitFor();
  await check('选择三项实际调用生产导入器，短记忆暂停、知识保存、会话不授权', () => {
    const fixture = window.memoryTransferFixture;
    const projects = JSON.parse(fixture.disk.get('codeghost.project-memory.v1'));
    const sessions = JSON.parse(fixture.disk.get('codeghost.sessions')).work;
    if (projects.length !== 1 || projects[0].enabled || fixture.docs.length !== 1) throw Error('短记忆或知识导入错误');
    const anchor = sessions.find(item => item.id.startsWith('work-memory-'));
    if (!anchor || anchor.workspacePath || !anchor.archivedAt || anchor.turnCount !== 205 || anchor.lastVerification) throw Error('会话锚点不应恢复授权和验证');
  });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => {
      document.querySelector('#app').setAttribute('data-theme', theme);
      const canvas = getComputedStyle(document.querySelector('.memory-transfer')).getPropertyValue('--canvas').trim();
      if (canvas !== (theme === 'light' ? '#f4f7fb' : '#181818')) throw Error('主题没有真正作用于迁移面板');
    }, theme);
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('.memory-transfer-preview').scrollIntoViewIfNeeded();
      await check('记忆迁移布局 ' + theme + '-' + width, () => {
        const panel = document.querySelector('.memory-transfer');
        if (panel.scrollWidth > panel.clientWidth + 2) throw Error('迁移面板横向溢出');
        for (const input of panel.querySelectorAll('input[type=checkbox]')) if (input.clientWidth < 13) throw Error('勾选框挤压');
        for (const action of panel.querySelectorAll('button')) if (action.clientWidth && action.scrollWidth > action.clientWidth + 2) throw Error('按钮文字溢出');
      });
      await page.screenshot({ path: path.join(evidence, 'transfer-' + theme + '-' + width + '.png') });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await chooseImport();
  await page.locator('.memory-transfer-item input').nth(1).check();
  await page.locator('.memory-transfer-item input').nth(2).check();
  await page.locator('.memory-transfer-item input').nth(3).check();
  await targetConsent().check(); await consent().check();
  await button('确认导入所选3项').click();
  await page.getByText('本次新增0项，相同内容3项', { exact: false }).waitFor();
  await check('同一ZIP重复导入不重复追加或覆盖', () => {
    if (JSON.parse(window.memoryTransferFixture.disk.get('codeghost.sessions')).work.filter(item => item.id.startsWith('work-memory-')).length !== 1) throw Error('会话重复');
  });
  await page.evaluate(() => { window.memoryTransferFixture.docs[0].content = '外部编辑器新内容'; });
  await chooseImport();
  await page.locator('.memory-transfer-item input').nth(3).check();
  await targetConsent().check(); await consent().check();
  await button('确认导入所选1项').click();
  await page.getByText('手工合并', { exact: false }).waitFor();
  await check('冲突可见且不覆盖、不自动重试', () => {
    if (window.memoryTransferFixture.docs[0].content !== '外部编辑器新内容') throw Error('不应覆盖冲突');
  });
  await page.evaluate(() => {
    const fixture = window.memoryTransferFixture;
    fixture.otherDocs.set('D:/fixture/second-source', [{ ...fixture.docs[0], content: '第二来源的同名知识' }]);
    fixture.otherDocs.set('D:/fixture/second-target', []);
    fixture.nextDirectory = [fixture.workspace.toUpperCase(), 'D:/fixture/second-source'];
  });
  await button('添加项目文件夹').click();
  assert.equal(await page.locator('.memory-transfer-sources li').count(), 2);
  await button('准备本机备份').click();
  await page.getByRole('heading', { name: '待保存备份' }).waitFor();
  await page.locator('.memory-transfer-sources li').last().getByRole('button', { name: '移除知识来源 D:/fixture/second-source', exact: true }).click();
  assert.equal(await page.getByRole('heading', { name: '待保存备份' }).count(), 0);
  await button('添加项目文件夹').click();
  await button('准备本机备份').click();
  await page.getByRole('heading', { name: '待保存备份' }).waitFor();
  await consent().check(); await button('保存ZIP备份').click();
  await page.getByText('ZIP已保存到你选择的位置。', { exact: false }).waitFor();
  await check('显式多选来源去重，修改后旧预览失效，v2归档不带目录', () => {
    const fixture = window.memoryTransferFixture;
    const data = JSON.parse(fixture.archive);
    if (data.version !== 2 || data.scope.knowledgeWorkspaces.length !== 2 || data.knowledge.length !== 2) throw Error('多来源范围不完整');
    if (new Set(data.knowledge.map(item => item.workspace)).size !== 2 || fixture.archive.includes('D:/fixture/second-source')) throw Error('来源标识不安全');
  });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => document.querySelector('#app').setAttribute('data-theme', theme), theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('.memory-transfer-sources').scrollIntoViewIfNeeded();
      await check('多来源目录布局 ' + theme + '-' + width, () => {
        const sources = document.querySelector('.memory-transfer-sources');
        if (sources.scrollWidth > sources.clientWidth + 2 || sources.querySelectorAll('li').length !== 2) throw Error('多来源列表布局错误');
      });
      await page.screenshot({ path: path.join(evidence, 'multi-' + theme + '-' + width + '.png') });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await chooseImport();
  await page.locator('.memory-transfer-item input').last().check();
  await targetConsent().check(); await consent().check();
  const secondSource = await page.evaluate(async () => (await import('/src/api/projectMemory.ts')).projectMemoryWorkspaceKey('D:/fixture/second-source'));
  const sourceProject = page.getByRole('combobox', { name: '查看来源项目', exact: true });
  await sourceProject.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await sourceProject.click();
  await page.getByRole('listbox', { name: '查看来源项目', exact: true }).waitFor({ state: 'visible' });
  await page.getByRole('listbox', { name: '查看来源项目', exact: true }).getByRole('option').filter({ hasText: secondSource }).click();
  assert.ok((await sourceProject.innerText()).includes(secondSource));
  assert.equal(await targetConsent().isChecked(), false);
  assert.equal(await page.locator('.memory-transfer-item input:checked').count(), 0);
  await page.evaluate(() => { window.memoryTransferFixture.nextDirectory = 'D:/fixture/second-target'; });
  await button('选择本机目标项目').click();
  assert.equal(await consent().isChecked(), false); assert.equal(await targetConsent().isChecked(), false);
  await page.locator('.memory-transfer-item input').last().check();
  await consent().check();
  assert.equal(await button('确认导入所选1项').isDisabled(), true);
  await targetConsent().check(); await button('确认导入所选1项').click();
  await page.getByText('本次新增1项', { exact: false }).waitFor();
  await check('切换来源和目标必须重新确认，只将第二来源知识写入第二目标', () => {
    const fixture = window.memoryTransferFixture;
    if (fixture.knowledge('D:/fixture/second-target')[0]?.content !== '第二来源的同名知识') throw Error('目标映射错误');
    if (fixture.docs[0].content !== '外部编辑器新内容') throw Error('第一目标被串写');
    if (fixture.calls.some(call => call.command === 'knowledge_operation' && ![fixture.workspace, 'D:/fixture/second-source', 'D:/fixture/second-target'].includes(call.args.workspacePath))) throw Error('读取未选项目');
  });
  await page.evaluate(() => {
    const fixture = window.memoryTransferFixture;
    const data = JSON.parse(fixture.archive);
    data.version = 1;
    data.scope = { knowledgeWorkspace: data.scope.knowledgeWorkspaces[0], knowledge: 'current-project-only', sessions: 'memory-anchors-only' };
    data.knowledge = data.knowledge.filter(item => item.workspace === data.scope.knowledgeWorkspace).map(({ workspace: _workspace, ...draft }) => draft);
    fixture.archive = JSON.stringify(data);
  });
  await chooseImport();
  assert.equal(await page.getByText('v1 · 个人', { exact: false }).count(), 1);
  await check('旧v1备份在同一界面继续预览并保留单来源隔离', () => {
    const data = JSON.parse(window.memoryTransferFixture.archive);
    const count = data.users.length + data.projects.reduce((sum, group) => sum + group.memories.length, 0) + data.sessions.length + data.knowledge.length;
    if (document.querySelectorAll('.memory-transfer-item').length !== count) throw Error('旧备份展示不完整');
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, [], '记忆迁移回归不得连接外部业务');
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ boundary: '真实React组件与生产导入器，隔离Chromium/显式内存KV/文件对话框/知识夹具；不是Tauri、跨机或Provider验收', results }, null, 2));
  console.log('Evidence: ' + evidence);
} catch (error) {
  writeFileSync(path.join(evidence, 'failure.txt'), await page.locator('body').innerText());
  await page.screenshot({ path: path.join(evidence, 'failure.png') });
  throw error;
} finally {
  writeFileSync(path.join(evidence, 'javascript-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  writeFileSync(path.join(evidence, 'page-errors.json'), JSON.stringify(errors));
  await browser.close();
}
