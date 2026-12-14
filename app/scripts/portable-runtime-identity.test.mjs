import assert from 'node:assert/strict';
import test from 'node:test';
import { portableRuntimeIdentity } from './portable-runtime-identity.mjs';
const valid = { productId: 'cn.modelghost.codeghost', engine: 'CodeGhost', version: '0.0.5.43', protocolVersion: 1,
  capabilities: ['inspect', 'configuration', 'history', 'model-route'], maxRunSeconds: 86400, networkRequests: 0 };
test('启动器只绑定实际核心公开身份，不携带构建路径、私有配置或重复能力', () => {
  assert.deepEqual(portableRuntimeIdentity({ ...valid, capabilities: [...valid.capabilities, 'history'], executable: 'private-build-path', apiKey: 'fixture-only' }), valid);
});
test('错误程序、版本、能力、网络语义和运行边界拒绝进入载荷', () => {
  for (const value of [null, {}, { ...valid, productId: 'other' }, { ...valid, engine: 'other' }, { ...valid, protocolVersion: 2 },
    { ...valid, version: 'development' }, { ...valid, capabilities: [] }, { ...valid, capabilities: null },
    { ...valid, capabilities: [...valid.capabilities, 'invalid\nvalue'] }, { ...valid, capabilities: Array(65).fill('history') },
    { ...valid, networkRequests: 1 }, { ...valid, maxRunSeconds: 0 }, { ...valid, maxRunSeconds: 86401 }, { ...valid, maxRunSeconds: 1.5 }]) {
    assert.throws(() => portableRuntimeIdentity(value));
  }
});
