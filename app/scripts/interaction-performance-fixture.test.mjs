import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

function backend(serialized = false) {
  class Storage {
    values = new Map();
    setItem(key, value) { this.values.set(key, String(value)); }
  }
  const window = {};
  const localStorage = new Storage();
  const environment = {
    window, Storage, localStorage,
    PerformanceObserver: class {
      observe(options) { assert.equal(options.type, 'longtask'); }
    },
  };
  if (serialized) vm.runInNewContext(`(${interactionBackendFixture.toString()})()`, environment);
  else interactionBackendFixture(environment);
  return { ...window.__interactionBackend, invoke: window.__TAURI_INTERNALS__.invoke, localStorage };
}

const target = 'codeghost.fixture.balance';
const limit = 'codeghost.fixture.limit';
const ledger = 'codeghost.fixture.ledger';
const guarded = 'persistent_kv_compare_exchange_guarded';
const result = value => JSON.parse(JSON.stringify(value));

test('原生写入观测按准确键记录，不把偏好写入误算成会话重写', async () => {
  const fixture = backend();
  for (const key of ['codeghost.prefs.v1', 'codeghost.sessions', 'codeghost.prefs.v1']) {
    await fixture.invoke('persistent_kv_set', { key, value: key });
  }
  assert.deepEqual(result(fixture.kvWrites), ['codeghost.prefs.v1', 'codeghost.sessions', 'codeghost.prefs.v1']);
  assert.equal(fixture.kvWrites.filter(key => key === 'codeghost.sessions').length, 1);
  assert.equal(fixture.disk.get('codeghost.sessions'), 'codeghost.sessions');
});

for (const serialized of [false, true]) test(`存储观测与原比较交换的创建、冲突、更新和删除；序列化=${serialized}`, async () => {
  const fixture = backend(serialized);
  fixture.localStorage.setItem('fixture', 'value');
  assert.deepEqual(result(fixture.writes), ['fixture']);
  const exchange = (expected, value) => fixture.invoke('persistent_kv_compare_exchange', { key: target, expected, value });
  assert.deepEqual(result(await exchange(null, '0')), { swapped: true, currentValue: '0' });
  assert.deepEqual(result(await exchange(null, '1')), { swapped: false, currentValue: '0' });
  assert.deepEqual(result(await exchange('0', '1')), { swapped: true, currentValue: '1' });
  assert.deepEqual(result(await exchange('1', null)), { swapped: true, currentValue: null });
  assert.equal(fixture.disk.has(target), false);
  assert.deepEqual(result(fixture.unknown), []);
});

test('全部快照匹配才写目标，保护键和缺失键保持不变', async () => {
  const fixture = backend();
  fixture.disk.set(limit, '1');
  fixture.disk.set(ledger, '0');
  const guards = [{ key: limit, expected: '1' }, { key: ledger, expected: '0' }, { key: 'codeghost.fixture.absent', expected: null }];
  assert.deepEqual(result(await fixture.invoke(guarded, { key: target, expected: null, value: '0.6', guards })),
    { swapped: true, currentValue: '0.6' });
  assert.deepEqual(result([...fixture.disk]), [[limit, '1'], [ledger, '0'], [target, '0.6']]);
  assert.deepEqual(result(await fixture.invoke(guarded, { key: target, expected: '0.6', value: null, guards })),
    { swapped: true, currentValue: null });
  assert.deepEqual(result([...fixture.disk]), [[limit, '1'], [ledger, '0']]);
});

for (const conflictingKey of [target, limit, ledger]) {
  test(`目标或任一保护键冲突均不部分写入：${conflictingKey}`, async () => {
    const fixture = backend();
    fixture.disk.set(target, '0');
    fixture.disk.set(limit, '1');
    fixture.disk.set(ledger, '0');
    fixture.disk.set(conflictingKey, 'changed');
    const before = [...fixture.disk];
    for (const value of ['0.6', null]) {
      const response = await fixture.invoke(guarded, { key: target, expected: '0', value,
        guards: [{ key: limit, expected: '1' }, { key: ledger, expected: '0' }] });
      assert.deepEqual(result(response), { swapped: false, currentValue: fixture.disk.get(target) });
      assert.deepEqual([...fixture.disk], before);
    }
  });
}

test('目标缺失但保护键冲突时不创建，返回实际目标值null', async () => {
  const fixture = backend();
  for (const expected of ['missing', '']) {
    assert.deepEqual(result(await fixture.invoke(guarded, { key: target, expected: null, value: '0.6',
      guards: [{ key: limit, expected }] })), { swapped: false, currentValue: null });
    assert.equal(fixture.disk.size, 0);
  }
});

test('保护键上限16可用，超限、缺参、重复及目标自保护都拒绝且不写入', async () => {
  const fixture = backend();
  const guards = Array.from({ length: 16 }, (_, index) => ({ key: `codeghost.fixture.guard-${index}`, expected: null }));
  assert.equal((await fixture.invoke(guarded, { key: target, expected: null, value: '0', guards })).swapped, true);
  const before = [...fixture.disk];
  for (const invalid of [undefined, {}, [...guards, { key: limit, expected: null }],
    [{ key: limit, expected: null }, { key: limit, expected: null }], [{ key: target, expected: '0' }]]) {
    await assert.rejects(fixture.invoke(guarded, { key: target, expected: '0', value: '1', guards: invalid }), /存储快照保护条件/);
    assert.deepEqual([...fixture.disk], before);
  }
});

test('同一快照的并发预约只能一次成功，空保护列表仍保留目标比较', async () => {
  const fixture = backend();
  fixture.disk.set(target, '0');
  const responses = await Promise.all(Array.from({ length: 4 }, () => fixture.invoke(guarded,
    { key: target, expected: '0', value: '0.6', guards: [] })));
  assert.equal(responses.filter(response => response.swapped).length, 1);
  assert.equal(responses.every(response => response.currentValue === '0.6'), true);
  assert.equal(fixture.disk.get(target), '0.6');
});

test('未知IPC仍明确拒绝并记录，不能以兜底成功掩盖新合同', async () => {
  const fixture = backend();
  await assert.rejects(fixture.invoke('fixture_unknown'), /合成性能测试拒绝原生操作/);
  assert.deepEqual(result(fixture.unknown), ['fixture_unknown']);
  assert.deepEqual(result(fixture.calls), ['fixture_unknown']);
  assert.equal(fixture.disk.size, 0);
});
