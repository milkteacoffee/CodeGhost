import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyBrowserSnapshot } from '../api/embeddedBrowser';
import { authorizeWebView, operateWebView, webViewGrant } from '../api/webViewTool';

function createPanel() {
  const state = { ...emptyBrowserSnapshot('owner'), url: 'https://example.org/?private=1', phase: 'ready' as const, visible: true };
  const calls: string[] = [];
  let afterCapture = () => {};
  const panel = {
    visible: () => state.visible,
    snapshot: async () => state,
    navigate: async (action: string, url?: string) => {
      calls.push(action);
      if (url) state.url = url;
      return true;
    },
    capture: async (request: { url: string; action: string; direction?: string }) => {
      calls.push(request.action + (request.direction ?? ''));
      afterCapture();
      return { url: request.url, width: 400, height: 700, imageBase64: 'iVBORw0KGgo=' };
    },
  };
  const stop = authorizeWebView('one', panel);
  return { state, calls, stop, panel, onCapture: (fn: () => void) => { afterCapture = fn; } };
}

test('搜索、观察、翻页和后退独立于桌面，结果正文不带图片或查询参数', async () => {
  const { state, calls, stop } = createPanel();
  try {
    const frame = await operateWebView({ action: 'observe' }, 'one');
    assert.equal(frame.images?.length, 1);
    assert.doesNotMatch(JSON.stringify(frame.result), /private|iVBOR/);
    assert.ok((await operateWebView({ action: 'search', query: '开发 #1 & 2' }, 'one')).success);
    assert.equal(new URL(state.url).searchParams.get('q'), '开发 #1 & 2');
    assert.equal(new URL(state.url).hostname, 'www.bing.com');
    assert.ok((await operateWebView({ action: 'scroll', direction: 'up' }, 'one')).success);
    assert.ok((await operateWebView({ action: 'navigate', url: 'example.com' }, 'one')).success);
    assert.equal(state.url, 'https://example.com/');
    assert.ok((await operateWebView({ action: 'back' }, 'one')).success);
    assert.deepEqual(calls, ['observe', 'navigate', 'observe', 'scrollup', 'navigate', 'observe', 'back', 'observe']);
  } finally { stop(); }
});

test('拒绝未授权、非公开页面、隐藏面板和非预定操作', async () => {
  const { state, calls, stop } = createPanel();
  try {
    for (const url of ['file:///test', 'http://example.com', 'https://127.1', 'https://10.0.0.1/',
      'https://[::1]', 'https://test.local', 'https://intranet', 'https://u:p@example.com', 'javascript:alert(1)']) {
      assert.equal((await operateWebView({ action: 'navigate', url }, 'one')).success, false, url);
    }
    for (const args of [{ action: 'scroll' }, { action: 'evaluate' }, { action: 'search', query: ' ' }])
      assert.equal((await operateWebView(args, 'one')).success, false);
    assert.equal((await operateWebView({ action: 'observe' }, 'two')).success, false);
    state.url = 'http://localhost:3000';
    assert.equal((await operateWebView({ action: 'observe' }, 'one')).success, false);
    state.visible = false;
    assert.equal(webViewGrant('one'), undefined);
    assert.deepEqual(calls, []);
  } finally { stop(); }
});

test('中途撤销、停止、重新授权和并发操作不会泄漏旧截图', async () => {
  const { stop, panel, onCapture } = createPanel();
  const controller = new AbortController();
  onCapture(() => controller.abort());
  const running = operateWebView({ action: 'observe' }, 'one', controller.signal);
  assert.equal((await operateWebView({ action: 'observe' }, 'one')).success, false);
  assert.equal((await running).images, undefined);
  let revoke = stop;
  onCapture(() => { stop(); revoke = authorizeWebView('one', panel); });
  assert.equal((await operateWebView({ action: 'observe' }, 'one')).images, undefined);
  stop();
  assert.ok(webViewGrant('one'));
  revoke();
  assert.equal(webViewGrant('one'), undefined);
});
