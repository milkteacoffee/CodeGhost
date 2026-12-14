import assert from 'node:assert/strict';
import test from 'node:test';
import { presentFailure } from '../api/failurePresentation';
import { headlessFailureMessage } from '../api/headlessFailure';

test('原生传输安全分类在错误卡片与CLI输出中均保留，不导出底层请求细节', () => {
  const cases = [
    ['TLS', 'TLS/证书握手失败', /TLS/],
    ['PROXY', '系统代理连接失败', /系统代理/],
    ['TIMEOUT', '连接超时', /超时/],
    ['NETWORK', '网络连接失败', /连不上厂商服务器/],
  ] as const;
  for (const [kind, reason, summary] of cases) {
    for (const input of [`TRANSPORT_${kind}: fixture-private-detail`,
      `尚未收到 fixture 的 HTTP 响应：${reason}。请检查后重试。\n\n本机传输信息：fixture-private-detail`]) {
      assert.match(presentFailure(input).summary, summary);
      const exported = headlessFailureMessage(input, 4);
      assert.ok(exported.startsWith(`TRANSPORT_${kind}：`), exported);
      assert.ok(!exported.includes('fixture-private-detail'));
    }
  }
});

test('上游正文或回调中的伪传输分类不能改写HTTP失败和未知错误', () => {
  for (const input of ['API_401: TRANSPORT_TLS: fixture-private-detail',
    '本地流回调执行失败：TRANSPORT_TLS: fixture-private-detail',
    'fixture-private-detail TRANSPORT_TLS:', 'TRANSPORT_TLS_EXTRA: fixture-private-detail']) {
    const exported = headlessFailureMessage(input, 4);
    assert.ok(!exported.startsWith('TRANSPORT_TLS'), exported);
    assert.ok(!exported.includes('fixture-private-detail'));
  }
});
