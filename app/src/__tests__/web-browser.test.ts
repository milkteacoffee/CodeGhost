import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebBrowserService, getWebBrowserChoice, isWebFile, webBrowserAvailable, WEB_BROWSER_KEY, WebBrowserError, type InstalledWebBrowser, type WebBrowserChoice, type WebBrowserTarget } from '../api/webBrowser';
import { persistentStorage } from '../api/persistentKv';
import { getLoginBrowser, setLoginBrowser } from '../api/browserPreference';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: {}, localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
const installed: InstalledWebBrowser[] = [
  { id: 'edge', name: 'untrusted label', path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', source: 'system' },
  { id: 'chrome', name: 'untrusted label', path: 'D:/工具 空格/chrome.exe', source: 'registry' },
];
const edge: WebBrowserChoice = { browser: 'edge', path: installed[0].path };
const chrome: WebBrowserChoice = { browser: 'chrome', path: installed[1].path };
const html = { id: 'page', kind: 'change' as const, status: 'ok' as const, path: '网页 #1.html', title: '网页', preview: 'html' as const };
const target: WebBrowserTarget = { kind: 'file', workspacePath: 'D:/project', artifact: html };
const preview: WebBrowserTarget = { kind: 'preview', workspacePath: 'D:/project', url: 'http://localhost:5173/', process: { workspace: 'D:/project', handle: 'fixture' } };
function fixture(overrides: Parameters<typeof createWebBrowserService>[0] = {}) {
  let saved: WebBrowserChoice | undefined;
  let scans = 0;
  let writes = 0;
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const service = createWebBrowserService({ discover: async () => { scans++; return installed; }, read: () => saved,
    write: choice => { saved = choice; writes++; }, flush: async () => {}, checkPreview: async () => 'running',
    launch: async (command, args) => { calls.push({ command, args }); }, timeoutMs: 20, ...overrides });
  return { service, calls, counts: () => ({ scans, writes }), saved: () => saved };
}
const kind = (expected: WebBrowserError['kind']) => (error: unknown) => error instanceof WebBrowserError && error.kind === expected;

test('网页浏览器独立保存，缺失/损坏配置不自动继承登录偏好', () => {
  storage.clear(); setLoginBrowser('chrome');
  assert.equal(getWebBrowserChoice(), undefined);
  for (const value of ['broken', 'null', '42', '{}', '{"browser":"firefox"}', '{"browser":"default","path":"C:/evil.exe"}',
    '{"browser":"edge","path":"./msedge.exe"}', '{"browser":"edge","path":"\\\\server\\\\msedge.exe"}']) {
    storage.set(WEB_BROWSER_KEY, value); assert.equal(getWebBrowserChoice(), undefined, value);
  }
  for (const value of [edge, chrome, { browser: 'default' }, { browser: 'edge', path: String.raw`\\?\C:\Edge\msedge.exe` }]) {
    persistentStorage.setItem(WEB_BROWSER_KEY, JSON.stringify(value)); assert.deepEqual(getWebBrowserChoice(), value);
  }
  assert.equal(getLoginBrowser(), 'chrome');
});

test('HTML文件白名单保留工作区、敏感文件、成功状态和扩展名边界', () => {
  assert.equal(isWebFile(html, 'D:/project'), true);
  assert.equal(isWebFile({ ...html, path: 'INDEX.HTM' }, 'D:/project'), true);
  for (const artifact of [undefined, { ...html, status: 'failed' as const }, { ...html, path: '../outside.html' },
    { ...html, path: '.env.html' }, { ...html, path: 'run.js' }, { ...html, path: 'image.svg' }, { ...html, path: 'E:/outside.html' }]) {
    assert.equal(isWebFile(artifact, 'D:/project'), false);
  }
  assert.equal(isWebFile(html), false);
});

test('探测仅返回白名单元数据，不写配置或启动，并规范显示名', async () => {
  const setup = fixture();
  assert.deepEqual((await setup.service.detect('D:/project')).map(item => item.name), ['Microsoft Edge', 'Google Chrome']);
  assert.deepEqual(setup.counts(), { scans: 1, writes: 0 }); assert.deepEqual(setup.calls, []);
  assert.equal(webBrowserAvailable(edge, installed), true);
  assert.equal(webBrowserAvailable({ ...edge, path: installed[1].path }, installed), false);
  assert.equal(webBrowserAvailable({ ...edge, path: 'C:/Edge\n/msedge.exe' }, installed), false);
  assert.equal(webBrowserAvailable({ ...edge, path: 'C:/Edge' + String.fromCharCode(127) + '/msedge.exe' }, installed), false);
  assert.equal(webBrowserAvailable({ ...edge, path: 'D:/moved/msedge.exe' }, installed), false);
});

test('空发现不是失败，未安装、重复、超量和伪造响应不冒充配置', async () => {
  assert.deepEqual(await fixture({ discover: async () => [] }).service.detect(), []);
  for (const response of [null, {}, [installed[0], installed[0]], [...installed, installed[0]], [null],
    [{ ...installed[0], id: 'firefox' }], [{ ...installed[0], path: 'C:/evil.exe' }], [{ ...installed[0], source: 'project' }]]) {
    await assert.rejects(fixture({ discover: async () => response }).service.detect(), kind('detect'));
  }
  await assert.rejects(fixture({ discover: async () => { throw Error('private secret'); } }).service.detect(), /未配置、未打开/);
});

test('探测有超时，迟到结果不写入或启动', async () => {
  let resolve!: (value: unknown) => void;
  const setup = fixture({ discover: () => new Promise(done => { resolve = done; }) });
  await assert.rejects(setup.service.detect(), kind('detect')); resolve(installed);
  assert.equal(setup.saved(), undefined); assert.deepEqual(setup.calls, []);
});

test('确认前复核，确认后保存；配置操作本身不打开网页', async () => {
  const setup = fixture();
  assert.equal(await setup.service.confirm(chrome, 'D:/project'), true);
  assert.deepEqual(setup.saved(), chrome); assert.deepEqual(setup.counts(), { scans: 1, writes: 1 }); assert.deepEqual(setup.calls, []);
  assert.equal(await setup.service.confirm({ browser: 'default' }), true);
  assert.deepEqual(setup.counts(), { scans: 1, writes: 2 });
});

test('取消/切换项目与移除浏览器不写配置，不静默改用默认', async () => {
  const setup = fixture();
  assert.equal(await setup.service.confirm(edge, 'D:/project', () => false), false);
  await assert.rejects(setup.service.confirm({ browser: 'edge', path: 'C:/moved/msedge.exe' }), kind('missing'));
  await assert.rejects(setup.service.confirm({ browser: 'edge' }), kind('missing'));
  assert.deepEqual(setup.counts(), { scans: 2, writes: 0 }); assert.deepEqual(setup.calls, []);
});

test('持久化失败明确报错，不启动；确认保存期间切换后不再打开', async () => {
  const setup = fixture({ flush: async () => { throw Error('disk full'); } });
  await assert.rejects(setup.service.confirm(edge), kind('save')); assert.deepEqual(setup.calls, []);
  let current = true;
  const late = fixture({ flush: async () => { current = false; } });
  assert.equal(await late.service.confirm(edge, undefined, () => current), false);
});

test('指定Edge/Chrome及系统默认均走现有原生IPC，路径固定且不使用shell', async () => {
  for (const choice of [edge, chrome, { browser: 'default' as const }]) {
    const setup = fixture(); assert.equal(await setup.service.open(target, choice), true);
    assert.deepEqual(setup.calls, [{ command: 'open_artifact_web', args: { browser: choice.browser, browserPath: choice.path, workspacePath: 'D:/project', path: html.path } }]);
  }
  const setup = fixture(); assert.equal(await setup.service.open(preview, chrome), true);
  assert.equal(setup.calls[0].command, 'open_local_preview_url'); assert.equal(setup.calls[0].args.url, preview.url);
});

test('预览必须是同工作区回环地址，退出和未知进程不能打开', async () => {
  for (const url of ['bad', 'file:///C:/index.html', 'http://192.168.1.2:5173', 'https://example.test/', 'http://user:pass@localhost:5173']) {
    const setup = fixture(); await assert.rejects(setup.service.open({ ...preview, url }, edge), kind('target')); assert.deepEqual(setup.calls, []);
  }
  await assert.rejects(fixture().service.open({ ...preview, process: { workspace: 'D:/other', handle: 'fixture' } }, edge), kind('target'));
  for (const status of ['exited', 'unknown'] as const) {
    await assert.rejects(fixture({ checkPreview: async () => status }).service.open(preview, edge), kind('target'));
  }
  const setup = fixture(); await setup.service.open({ ...preview, url: 'http://[::1]:5173/' }, edge); assert.equal(setup.calls.length, 1);
});

test('不合格文件、未确认路径和消失浏览器均不打开或降级', async () => {
  await assert.rejects(fixture().service.open({ ...target, artifact: { ...html, path: 'run.js' } }, edge), kind('target'));
  await assert.rejects(fixture().service.open(target, { browser: 'edge' }), kind('missing'));
  const setup = fixture({ discover: async () => [] });
  await assert.rejects(setup.service.open(target, edge), kind('missing')); assert.deepEqual(setup.calls, []);
});

test('打开前各异步阶段检查身份，旧结果不启动；启动失败不泄露原生错误', async () => {
  let current = false;
  const setup = fixture(); assert.equal(await setup.service.open(preview, edge, () => current), false); assert.deepEqual(setup.calls, []);
  assert.equal(await setup.service.open(target, edge, () => current), false);
  current = true;
  const late = fixture({ flush: async () => { current = false; } });
  assert.equal(await late.service.open(target, edge, () => current), false); assert.deepEqual(late.calls, []);
  await assert.rejects(fixture({ launch: async () => { throw Error('private secret'); } }).service.open(target, edge), error => kind('open')(error) && !String(error).includes('secret'));
  await assert.rejects(fixture({ flush: async () => { throw Error('disk'); } }).service.open(target, edge), kind('open'));
});

test('默认依赖实际走浏览器检测与配置存储IPC，非另建执行链路', async () => {
  const calls: string[] = [];
  (window as any).__TAURI_INTERNALS__ = { invoke: async (command: string) => { calls.push(command); return command === 'detect_web_browsers' ? installed : undefined; } };
  const service = createWebBrowserService();
  assert.equal(await service.confirm(edge, 'D:/project'), true);
  assert.deepEqual(service.read(), edge);
  assert.equal(await service.open(target, edge), true);
  assert.ok(calls.includes('persistent_kv_set'));
  assert.equal(calls.filter(command => command === 'detect_web_browsers').length, 2);
  assert.equal(calls.at(-1), 'open_artifact_web');
  delete (window as any).__TAURI_INTERNALS__;
});
