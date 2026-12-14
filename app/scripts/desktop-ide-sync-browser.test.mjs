import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url)), output = path.resolve(process.env.CODEGHOST_DESKTOP_SYNC_EVIDENCE || path.join(app, '../.dgb-local/sync-stability-20261205/desktop-browser'));
await mkdir(output, { recursive: true });
const entry = path.join(app, '.dgb-local/idea-session-sync-20261204/desktop.html'); await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/desktop-ide-sync.browser.tsx"></script></html>');
const bundle = await build({ root: app, configFile: false, envDir: false, publicDir: false, plugins: [react(), tailwindcss()],
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, target: 'es2022', sourcemap: true, rollupOptions: { input: entry } } });
const files = new Map(bundle.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
for (const item of bundle.output.filter(item => item.fileName.endsWith('.map'))) await writeFile(path.join(output, path.basename(item.fileName)), item.source);
const server = createServer((req, res) => { const pathname = new URL(req.url, 'http://fixture').pathname; const name = pathname === '/' ? [...files.keys()].find(name => name.endsWith('.html')) : pathname.slice(1);
  res.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8'); res.end(files.get(name) || ''); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port, report = { errors: [], checks: [], external: [] };
let browser, page;
function backend() {
  const session = (id, title) => ({ id, title, workspacePath: 'D:/fixture/shared', workspaceKind: 'project', model: 'fixture', status: 'done', badge: ['done', '完成'],
    time: '', meta: '', chips: [], files: [], messages: [{ t: 'user', text: '合成目标' }], updatedAt: '2026-12-04T01:00:00Z' });
  const disk = { 'codeghost.sessions': JSON.stringify({ work: [session('one', '原会话'), session('two', '另一个会话')] }),
    'codeghost.prefs.v1': JSON.stringify({ providerId: 'fixture', model: 'original-model' }) };
  window.__disk = disk;
  if (location.search.includes('fresh')) delete disk['codeghost.sessions'];
  window.__syncCalls=[];
  const invoke = async (command, args = {}) => {
    window.__syncCalls.push({command,key:args.key});
    if (window.__failGet && command === 'persistent_kv_get') throw Error('独立夹具模拟读取失败');
    if (window.__failHistory && command === 'persistent_kv_get' && args.key==='codeghost.sessions') throw Error('独立历史读取失败');
    if (command === 'persistent_kv_list') return Object.entries(disk).map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_get') return disk[args.key] ?? null;
    if(command==='persistent_kv_sync_snapshot')return Promise.all(['codeghost.provider-config.v1','codeghost.prefs.v1','codeghost.sessions'].map(async key=>{
      const value=disk[key]??null;
      const revision=value===null?'absent':Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
      const changed=args.known?.[key]!==revision;
      return {key,revision,changed,...(changed&&(key!=='codeghost.sessions'||value===null)?{value}:{})};
    }));
    if (command === 'persistent_kv_set') { disk[args.key] = args.value; return {}; }
    if (command === 'persistent_kv_remove') { delete disk[args.key]; return {}; }
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'plugin:event|listen' || command === 'plugin:event|unlisten') return 1;
    if (command === 'history_request') return { items: [], total: 0 };
    if (command === 'persistent_kv_compare_exchange') { const currentValue = disk[args.key] ?? null; if (currentValue !== args.expected) return { swapped: false, currentValue };
      disk[args.key] = args.value; return { swapped: true, currentValue: args.value }; }
    throw Error('Unexpected local fixture operation: ' + command);
  };
  window.__TAURI__ = { core: { invoke } }; window.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1 };
}
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } }); await context.addInitScript(backend);
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false }); await page.goto(origin);
  await page.getByRole('button', { name: '重命名会话：原会话', exact: true }).waitFor();
  await page.evaluate(() => window.__codeghostFlushPersistentKv());
  await page.getByRole('textbox', { name: '桌面草稿' }).fill('未发送内容');
  await page.evaluate(() => { const value = JSON.parse(window.__disk['codeghost.sessions']); value.work[0].title = '插件修改后的名称'; window.__disk['codeghost.sessions'] = JSON.stringify(value);
    window.__disk['codeghost.prefs.v1'] = '{"providerId":"new-provider","model":"new-model"}'; window.dispatchEvent(new Event('focus')); });
  await page.getByRole('button', { name: '重命名会话：插件修改后的名称', exact: true }).waitFor();
  await page.waitForFunction(() => window.__desktopState.model === 'new-model');
  assert.equal(await page.getByRole('textbox', { name: '桌面草稿' }).inputValue(), '未发送内容');
  await page.getByRole('button', { name: '重命名会话：插件修改后的名称', exact: true }).click();
  await page.getByRole('textbox', { name: '会话名称', exact: true }).fill('桌面重命名'); await page.getByRole('button', { name: '保存会话名称' }).click();
  await page.waitForFunction(() => JSON.parse(window.__disk['codeghost.sessions']).work[0].title === '桌面重命名');
  const rows = page.locator('.session-managed-row'); await rows.nth(1).dragTo(rows.nth(0));
  await page.waitForFunction(() => JSON.parse(window.__disk['codeghost.sessions']).work.find(row => row.id === 'two').listOrder === 0);
  await page.evaluate(() => { const value = JSON.parse(window.__disk['codeghost.sessions']); value.work = value.work.filter(row => row.id !== 'one'); window.__disk['codeghost.sessions'] = JSON.stringify(value); window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(() => window.__desktopState.sessions.work.length === 1);
  assert.equal(await page.getByRole('textbox', { name: '桌面草稿' }).inputValue(), '未发送内容');
  await page.screenshot({ path: path.join(output, 'desktop-synchronized.png') });
  await page.evaluate(async()=>{
    await window.__codeghostFlushPersistentKv();await window.__syncDesktopStorage();
    const before=window.__syncCalls.filter(call=>call.command==='persistent_kv_get'&&call.key==='codeghost.sessions').length;
    for(let index=0;index<5;index++)await window.__syncDesktopStorage();
    const after=window.__syncCalls.filter(call=>call.command==='persistent_kv_get'&&call.key==='codeghost.sessions').length;
    if(after!==before)throw Error('未变化历史被重复完整读取');
  });
  report.checks.push('内容未变化的五轮后台探测不再完整读取历史正文');
  await page.evaluate(()=>{
    const sessions=JSON.parse(window.__disk['codeghost.sessions']);sessions.work[0].title='历史恢复后的名称';window.__disk['codeghost.sessions']=JSON.stringify(sessions);
    window.__disk['codeghost.prefs.v1']='{"providerId":"recovered-provider","model":"configuration-during-history-failure"}';
    window.__failHistory=true;window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(()=>window.__desktopState.model==='configuration-during-history-failure');
  assert.equal(await page.getByRole('button',{name:'重命名会话：历史恢复后的名称',exact:true}).count(),0);
  assert.equal(await page.getByRole('textbox',{name:'桌面草稿'}).inputValue(),'未发送内容');
  await page.evaluate(async()=>{window.__failHistory=false;await window.__syncDesktopStorage();});
  await page.getByRole('button',{name:'重命名会话：历史恢复后的名称',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__syncDesktopIssues().filter(issue=>issue.key==='codeghost.sessions').length),0);
  report.checks.push('历史读取失败不阻断模型偏好同步，草稿保留，恢复后自动吸收最新历史');
  report.checks.push('真实桌面 Store/React 吸收插件重命名、模型偏好与删除', '桌面改名和拖动回写共享存储，外部同步保留未发送草稿');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await page.evaluate(() => window.__unmountDesktopSync());
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  const fresh = await browser.newContext({ viewport: { width: 900, height: 700 } }); await fresh.addInitScript(backend);
  const emptyPage = await fresh.newPage(); await emptyPage.goto(origin + '/?fresh=1');
  await emptyPage.getByText('0 个会话', { exact: true }).waitFor();
  await emptyPage.getByRole('textbox', { name: '桌面草稿' }).fill('空历史启动的未发送内容');
  await emptyPage.evaluate(() => { window.__disk['codeghost.sessions'] = JSON.stringify({ work: [{ id: 'plugin-first', title: '插件第一条项目对话',
    workspaceKind: 'project', workspacePath: 'D:/fixture/shared', model: 'fixture', status: 'done', badge: ['done', '已回复'],
    time: '', meta: '', files: [], chips: [], messages: [{ t: 'user', text: 'PLUGIN_FIRST_CONTEXT' }] }] }); });
  await emptyPage.getByRole('button', { name: '刷新共享历史', exact: true }).click();
  await emptyPage.getByRole('button', { name: '重命名会话：插件第一条项目对话', exact: true }).waitFor();
  assert.equal(await emptyPage.getByRole('textbox', { name: '桌面草稿' }).inputValue(), '空历史启动的未发送内容');
  assert.equal(await emptyPage.evaluate(() => window.__desktopState.sessions.work[0].messages[0].text), 'PLUGIN_FIRST_CONTEXT');
  await emptyPage.screenshot({ path: path.join(output, 'empty-pc-received-plugin-first.png') });
  await emptyPage.evaluate(() => window.__unmountDesktopSync()); await fresh.close();
  report.checks.push('空历史PC主动刷新接收插件首条项目会话与上下文，未发送草稿保留'); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; if (page) { report.fixture = await page.evaluate(() => ({ disk: window.__disk, state: window.__desktopState })); await page.screenshot({ path: path.join(output, 'failure.png') }); await writeFile(path.join(output, 'failure.html'), await page.content()); } throw error; }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); server.close(); }
console.log(JSON.stringify(report));
