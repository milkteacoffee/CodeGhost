import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserViewport, createEmbeddedBrowserClient, emptyBrowserSnapshot, normalizeWebsiteAddress, type BrowserRequest } from '../api/embeddedBrowser';

test('地址支持域名、完整链接、回环和带端口的本地预览', () => {
  for (const [input, expected] of [['example.com', 'https://example.com/'], ['example.com:8443/a', 'https://example.com:8443/a'],
    ['localhost:3000', 'http://localhost:3000/'], ['127.0.0.1:9000/test', 'http://127.0.0.1:9000/test'],
    ['[::1]:3000', 'http://[::1]:3000/'], ['  https://example.com/a?q=1#b  ', 'https://example.com/a?q=1#b'],
    ['https://例子.测试', 'https://xn--fsqu00a.xn--0zwm56d/']]) {
    assert.equal(normalizeWebsiteAddress(input), expected, input);
  }
});

test('拒绝脚本、文件、系统协议、明文凭据和平台内部主机', () => {
  for (const input of ['', 'https://', 'javascript:alert(1)', 'data:text/html,test', 'file:///C:/test.html', 'C:/test.html',
    'codeghost://login', 'tauri://localhost', 'ipc://localhost', 'https://user:pass@example.com', 'https://user@example.com',
    'http://tauri.localhost', 'http://ipc.localhost', 'https://sub.tauri.localhost', 'https://tauri.localhost.',
    'https://example.com/a b', 'https://example.com/\n', 'https://example.com/' + 'a'.repeat(8192), String.raw`https://example.com/	est`]) {
    assert.throws(() => normalizeWebsiteAddress(input), undefined, input);
  }
});

function fixture(overrides: Parameters<typeof createEmbeddedBrowserClient>[0] = {}) {
  const calls: BrowserRequest[] = [];
  let identity = 0;
  const client = createEmbeddedBrowserClient({ available: () => true, owner: () => 'synthetic-owner-' + (++identity), timeoutMs: 20,
    call: async request => { calls.push(request); return { ...emptyBrowserSnapshot(request.owner), url: request.url ?? '',
      phase: request.action === 'navigate' ? 'loading' : 'idle' }; }, ...overrides });
  return { client, calls };
}

test('网页预览环境明确不可用，不降级成 iframe 或偷偷外部打开', async () => {
  const sample = fixture({ available: () => false });
  await assert.rejects(sample.client.send('navigate', { url: 'example.com' }), /Windows 桌面版/);
  assert.equal(sample.calls.length, 0);
});

test('动作只走单一原生命令，导航地址会在 IPC 前规范化', async () => {
  const { client, calls } = fixture();
  const snapshot = await client.send('navigate', { url: 'example.com' });
  assert.equal(snapshot.url, 'https://example.com/');
  await client.send('layout', { visible: false }); await client.send('back'); await client.send('forward');
  await client.send('reload'); await client.send('stop'); await client.send('external', { url: snapshot.url });
  assert.deepEqual(calls.map(request => request.action), ['navigate', 'layout', 'back', 'forward', 'reload', 'stop', 'external']);
  assert.equal(calls[0].url, 'https://example.com/');
  assert.ok(calls.every(request => request.owner === 'synthetic-owner-1'));
});

test('关闭后停止心跳，再打开使用新身份，迟到的旧视图不能接管新会话', async () => {
  const { client, calls } = fixture();
  await client.send('navigate', { url: 'example.com' }); await client.send('close'); await client.send('layout', { visible: true });
  assert.equal(calls.length, 2);
  await client.send('navigate', { url: 'localhost:3000' });
  assert.notEqual(calls[0].owner, calls[2].owner);
});

test('异步动作跨客户端串行，关闭旧视图必须先于创建新视图', async () => {
  let release: () => void = () => {};
  const order: string[] = [];
  const first = fixture({ call: async request => {
    order.push(request.action);
    if (request.action === 'navigate') { await new Promise<void>(resolve => { release = resolve; }); }
    return emptyBrowserSnapshot(request.owner);
  }, timeoutMs: 1000 });
  const second = fixture({ call: async request => { order.push('new-' + request.action); return emptyBrowserSnapshot(request.owner); } });
  const starting = first.client.send('navigate', { url: 'example.com' });
  const closing = first.client.send('close'); const next = second.client.send('navigate', { url: 'example.net' });
  await new Promise(resolve => setTimeout(resolve, 5)); assert.deepEqual(order, ['navigate']);
  release(); await Promise.all([starting, closing, next]);
  assert.deepEqual(order, ['navigate', 'close', 'new-navigate']);
});

test('超时或失败不会卡死队列，也不展示原始错误中的敏感信息', async () => {
  const timed = fixture({ call: () => new Promise(() => {}) });
  await assert.rejects(timed.client.send('snapshot'), /响应超时/);
  const broken = fixture({ call: async () => { throw new Error('secret-token /private/path'); } });
  await assert.rejects(broken.client.send('snapshot'), error => !String(error).includes('secret-token') && /操作失败/.test(String(error)));
  await fixture().client.send('snapshot');
});

test('拒绝串会话、损坏状态和危险返回地址', async () => {
  for (const data of [null, {}, { ...emptyBrowserSnapshot(), owner: 'other-owner' },
    { ...emptyBrowserSnapshot('synthetic-owner-1'), phase: 'unknown' },
    { ...emptyBrowserSnapshot('synthetic-owner-1'), url: 'file:///secret' },
    { ...emptyBrowserSnapshot('synthetic-owner-1'), popupUrl: 'javascript:alert(1)' },
    { ...emptyBrowserSnapshot('synthetic-owner-1'), title: 'a'.repeat(641) }]) {
    const { client } = fixture({ call: async () => data });
    await assert.rejects(client.send('snapshot'));
  }
});

test('文档可交互与资源全部完成独立，不把慢资源误报为导航失败', async () => {
  for (const phase of ['loading', 'interactive', 'ready', 'stopped', 'error'] as const) {
    const { client } = fixture({ call: async () => ({ ...emptyBrowserSnapshot('synthetic-owner-1'),
      url: 'https://example.test/', phase }) });
    assert.equal((await client.send('snapshot')).phase, phase);
  }
});

test('桌面区域按真实像素缩放，弹窗、收起、隐藏和过小区域不显示原生视图', () => {
  let blocked = false;
  const style = { display: 'block', visibility: 'visible' };
  const root = { visibilityState: 'visible', querySelectorAll: () => blocked ? [{ getClientRects: () => [1] }] : [] };
  Object.assign(globalThis, { document: root, window: { devicePixelRatio: 1.5 }, innerWidth: 1440, innerHeight: 960,
    getComputedStyle: () => style });
  let rectangle = { left: 1000, top: 200, width: 320, height: 600 };
  const host = { getBoundingClientRect: () => rectangle } as unknown as HTMLElement;
  assert.deepEqual(browserViewport(host, true), { visible: true, bounds: { x: 1500, y: 300, width: 480, height: 900 } });
  assert.deepEqual(browserViewport(host, false), { visible: false });
  blocked = true; assert.deepEqual(browserViewport(host, true), { visible: false });
  style.display = 'none'; assert.equal(browserViewport(host, true).visible, true);
  blocked = false; root.visibilityState = 'hidden'; assert.deepEqual(browserViewport(host, true), { visible: false });
  root.visibilityState = 'visible'; rectangle = { left: -10, top: 200, width: 320, height: 600 };
  assert.deepEqual(browserViewport(host, true), { visible: false });
  rectangle = { left: 10, top: 20, width: 30, height: 600 }; assert.deepEqual(browserViewport(host, true), { visible: false });
});
