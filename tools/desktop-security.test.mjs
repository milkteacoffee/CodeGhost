import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const native = new URL('../app/src-tauri/', import.meta.url);
const read = file => JSON.parse(readFileSync(new URL(file, native), 'utf8'));
const config = read('tauri.conf.json');
const profiles = ['companion.json', 'default.json'].map(name => read('capabilities/' + name));

// 已有供应商支持用户自定义 HTTPS 地址。这里检查桌面权限是否扩大，
// 网页工具、模型请求和 Shell 的实际访问控制由各自宿主负责。
function checkPolicy(security) {
  assert.ok(!security.dangerousDisableAssetCspModification, '禁止关闭 Tauri 的 CSP 处理');
  assert.equal(security.capabilities, undefined, '内联能力需要独立审查');
  const limits = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'connect-src': ["'self'", 'ipc:', 'http://ipc.localhost', 'https:', 'http://localhost:*', 'http://127.0.0.1:*'],
    'img-src': ["'self'", 'asset:', 'data:', 'https:'],
    'media-src': ['blob:'],
    'style-src': ["'self'", "'unsafe-inline'"],
    'font-src': ["'self'", 'data:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'none'"],
  };
  const seen = new Set();
  for (const item of security.csp.split(';').map(x => x.trim()).filter(Boolean)) {
    const [name, ...values] = item.split(/\s+/);
    assert.ok(Object.hasOwn(limits, name) && !seen.has(name), '未知或重复的指令 ' + name);
    seen.add(name);
    assert.ok(values.length && values.every(value => value === "'none'" || limits[name].includes(value)), name);
  }
  for (const required of ['default-src', 'object-src', 'base-uri', 'form-action']) {
    assert.ok(seen.has(required), '缺少指令 ' + required);
  }
}

function checkWindows([companion, main]) {
  for (const profile of [companion, main]) {
    assert.equal(profile.remote, undefined, '禁止向远程页面授予 IPC');
    assert.equal(profile.webviews, undefined, '额外 WebView 需要审查');
  }
  assert.deepEqual(companion.windows, ['companion']);
  assert.deepEqual(companion.permissions, ['core:event:default']);
  assert.deepEqual(main.windows, ['main']);
  const allowed = new Set(['core:default', 'core:window:default', 'core:window:allow-close',
    'core:window:allow-minimize', 'core:window:allow-maximize', 'core:window:allow-unmaximize',
    'core:window:allow-toggle-maximize', 'core:window:allow-is-maximized',
    'core:window:allow-start-dragging', 'core:webview:default', 'core:event:default', 'dialog:default']);
  const origins = new Set(['https://*:*', 'http://localhost:*', 'http://127.0.0.1:*']);
  for (const permission of main.permissions) {
    if (typeof permission === 'string') {
      assert.ok(allowed.has(permission), permission);
    } else {
      assert.equal(permission.identifier, 'http:default');
      assert.ok(Array.isArray(permission.allow) && permission.allow.length > 0, '必须限定 HTTP 来源');
      for (const scope of permission.allow) {
        assert.ok(origins.has(scope.url), '未审查的 HTTP 来源');
        assert.deepEqual(Object.keys(scope), ['url']);
      }
    }
  }
}

test('发布配置限制可执行脚本、连接、嵌入对象与表单提交', () => {
  checkPolicy(config.app.security);
});

test('仅主窗口具有已列明的 HTTP 权限，桌面精灵只接收事件', () => {
  assert.deepEqual(readdirSync(new URL('capabilities/', native)).sort(), ['companion.json', 'default.json']);
  checkWindows(profiles);
});

test('放开脚本、任意出站、删除表单约束和重复指令均被拦截', () => {
  const { csp } = config.app.security;
  for (const changed of [csp + "; script-src 'unsafe-eval'", csp.replace('ipc:', 'ipc: *'),
    csp.replace("form-action 'none'", ''), csp + "; default-src 'self'"]) {
    assert.notEqual(changed, csp);
    assert.throws(() => checkPolicy({ csp: changed }), assert.AssertionError, changed);
  }
});

test('精灵越权、远程 IPC、未限定插件和新明文来源均被拦截', () => {
  for (const change of [
    ([companion]) => companion.permissions.push('http:default'),
    ([, main]) => { main.remote = { urls: ['https://example.invalid'] }; },
    ([, main]) => main.permissions.push('http:default'),
    ([, main]) => main.permissions.push({ identifier: 'http:default', allow: [{ url: 'http://*:*' }] }),
  ]) {
    const copy = structuredClone(profiles);
    change(copy);
    assert.throws(() => checkWindows(copy), assert.AssertionError);
  }
});
