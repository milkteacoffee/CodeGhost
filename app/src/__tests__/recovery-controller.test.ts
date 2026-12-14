import assert from 'node:assert/strict';
import test from 'node:test';
import { createUpdateController, type UpdateDependencies } from '../api/appUpdate';
const id = 'b'.repeat(64), receipt = { version: '0.0.4.6', sha256: id, bytes: 54 };
function fixture(overrides: Partial<UpdateDependencies> = {}) {
  let installs = 0;
  const controller = createUpdateController({ check: async () => { throw Error('合成离线'); }, capability: async () => ({ supported: true, reason: '' }),
    download: async () => receipt, progress: async () => () => {}, cancel: async () => {}, install: async () => { installs++; },
    prepareRollback: async () => receipt, ...overrides });
  return { controller, installs: () => installs };
}
test('本地回退独立于官网查询和下载，准备完成不自动安装，二次确认后沿用保存保护', async () => {
  let deny = true;
  const f = fixture({ beforeInstall: async () => { if (deny) throw Error('UPDATE_STORAGE_UNSAVED: 合成保存失败'); } });
  await f.controller.prepareRollback(id);
  assert.equal(f.controller.getSnapshot().kind, 'rollback'); assert.equal(f.controller.getSnapshot().release, undefined);
  assert.equal(f.installs(), 0); await f.controller.install(false); assert.equal(f.installs(), 0);
  assert.equal(f.controller.getSnapshot().receipt, receipt); deny = false;
  await f.controller.install(true); assert.equal(f.installs(), 0);
  await f.controller.install(false); assert.equal(f.installs(), 1);
});
test('无效ID、错误散列、版本和字节拒绝准备，原状态保留', async () => {
  const invalid = fixture(); await assert.rejects(() => invalid.controller.prepareRollback('../outside'), /不可用/);
  const missing = fixture({ prepareRollback: undefined }); await assert.rejects(() => missing.controller.prepareRollback(id), /不可用/);
  for (const patch of [{ sha256: 'a'.repeat(64) }, { version: 'bad' }, { bytes: 0 }, { bytes: 80_000_001 }, { bytes: 2.5 }]) {
    const f = fixture({ prepareRollback: async () => ({ ...receipt, ...patch }) });
    await assert.rejects(() => f.controller.prepareRollback(id), /异常/); assert.equal(f.controller.getSnapshot().status, 'idle'); assert.equal(f.installs(), 0);
  }
});
test('重复准备不重复执行，回退助手失败可从本地点重新准备而不下载', async () => {
  let finish!: (value: typeof receipt) => void;
  let deny = true, preparations = 0;
  const f = fixture({ prepareRollback: () => ++preparations === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(receipt), install: async () => { if (deny) throw Error('合成助手未就绪'); } });
  const pending = f.controller.prepareRollback(id);
  await assert.rejects(() => f.controller.prepareRollback(id), /尚未结束/);
  finish(receipt); await pending;
  await f.controller.install(false); assert.equal(f.controller.getSnapshot().status, 'available');
  assert.equal(f.controller.getSnapshot().receipt, undefined); assert.match(f.controller.getSnapshot().message, /本地恢复点保留/);
  assert.match(f.controller.getSnapshot().error, /助手未就绪/);
  await f.controller.prepareRollback(id); deny = false; await f.controller.install(false);
  assert.equal(f.controller.getSnapshot().status, 'installing'); assert.equal(preparations, 2);
});
