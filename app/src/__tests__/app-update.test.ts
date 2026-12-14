import assert from 'node:assert/strict';
import { createUpdateController, type UpdateDependencies, type UpdateProgress, type UpdateReceipt } from '../api/appUpdate';
import type { CodeGhostRelease, CodeGhostClientConfig } from '../api/clientConfig';

const release: CodeGhostRelease = { version: '0.0.0.322', sha256: 'a'.repeat(64), published: true, channel: 'preview', format: 'portable-exe', signed: false,
  downloadUrl: 'https://modelghost.cn/downloads/CodeGhost.exe', releasedAt: '2026-11-02T00:00:00Z' };
const config: CodeGhostClientConfig = { product: 'codeghost', release, docsUrl: 'https://modelghost.cn/codeghost-docs.html', changelogUrl: 'https://modelghost.cn/changelog.html', supportUrl: 'https://modelghost.cn/contact.html', privacyUrl: 'https://modelghost.cn/privacy.html' };
function fixture(overrides: Partial<UpdateDependencies> = {}) {
  const calls: string[] = [];
  let onProgress: (progress: UpdateProgress) => void = () => {};
  const controller = createUpdateController({
    check: async () => { calls.push('check'); return { currentVersion: '0.0.0.321', config, updateAvailable: true }; },
    capability: async () => ({ supported: true, reason: '' }),
    progress: async handler => { onProgress = handler; return () => { calls.push('unlisten'); }; },
    download: async () => { calls.push('download'); onProgress({ sha256: release.sha256, phase: 'verifying', received: 30, total: 30 }); return { version: release.version, sha256: release.sha256, bytes: 30 }; },
    install: async hash => { calls.push('install:' + hash); },
    cancel: async () => { calls.push('cancel'); }, ...overrides,
  });
  return { controller, calls, progress: (value: UpdateProgress) => onProgress(value) };
}

for (const failure of ['acquire', 'save', 'install', 'none'] as const) {
  let held = false;
  let saves = 0;
  const { controller } = fixture({
    acquireInstall: async () => {
      if (failure === 'acquire') { throw new Error('后台进程仍在运行'); }
      held = true;
      return () => { held = false; };
    },
    beforeInstall: async () => { saves++; if (failure === 'save') { throw new Error('保存失败'); } },
    install: async () => { if (failure === 'install') { throw new Error('更新助手失败'); } },
  });
  await controller.check(); await controller.download(); await controller.install(false);
  assert.equal(held, failure === 'none', '安装成功后保持互斥直到退出，失败必须释放：' + failure);
  assert.equal(saves, failure === 'acquire' ? 0 : 1);
  if (failure !== 'none') { assert.ok(controller.getSnapshot().error); }
}

let checks = 0;
async function check(name: string, run: () => Promise<void>) { await run(); checks += 1; console.log('✓ ' + name); }
await check('签名清单必须收到相同源码提交的原生验签回执', async () => {
  const signed = { ...release, manifestProof: { signature: 'f'.repeat(128), sourceCommit: 'c'.repeat(40) } };
  for (const verifiedCommit of [undefined, 'a'.repeat(40), signed.manifestProof.sourceCommit]) {
    const { controller } = fixture({
      check: async () => ({ currentVersion: '0.0.0.321', config: { ...config, release: signed }, updateAvailable: true }),
      download: async candidate => {
        assert.equal(candidate.manifestProof, signed.manifestProof);
        return { version: release.version, sha256: release.sha256, bytes: 30, verifiedCommit };
      },
    });
    await controller.check(); await controller.download();
    assert.equal(controller.getSnapshot().status, verifiedCommit === signed.manifestProof.sourceCommit ? 'ready' : 'available');
  }
});
await check('检查、下载、校验后点击即安装，有活动任务时拦截', async () => {
  const { controller, calls } = fixture();
  let notifications = 0; const unsubscribe = controller.subscribe(() => { notifications += 1; });
  await controller.install(false); await controller.download(); assert.deepEqual(calls, []);
  await controller.check(); assert.equal(controller.getSnapshot().status, 'available');
  await controller.download(); assert.equal(controller.getSnapshot().status, 'ready');
  assert.ok(!calls.some(value => value.startsWith('install')));
  await controller.install(true); assert.match(controller.getSnapshot().error, /任务正在运行/);
  await controller.install(false); assert.equal(controller.getSnapshot().status, 'installing');
  assert.equal(calls.filter(value => value.startsWith('install')).length, 1);
  await controller.check(); assert.equal(calls.filter(value => value === 'check').length, 1);
  assert.ok(notifications >= 5); unsubscribe();
});
await check('无更新、未开放下载与不支持更新不允许下载', async () => {
  for (const published of [true, false]) {
    const { controller, calls } = fixture({ check: async () => ({ currentVersion: '0.0.0.321', config: { ...config, release: { ...release, published } }, updateAvailable: false }) });
    await controller.check(); assert.equal(controller.getSnapshot().status, published ? 'current' : 'unpublished');
    await controller.download(); assert.deepEqual(calls, []);
  }
  const { controller, calls } = fixture({ capability: async () => ({ supported: false, reason: '开发版不支持' }) });
  await controller.check(); await controller.download(); assert.deepEqual(calls, ['check']);
});
await check('检查失败明确报错且可重试，不误报最新', async () => {
  const { controller } = fixture({ check: async () => { throw new Error('连接超时'); } });
  await controller.check(); assert.equal(controller.getSnapshot().status, 'error'); assert.match(controller.getSnapshot().error, /超时/);
  await controller.check(); assert.equal(controller.getSnapshot().status, 'error');
});
await check('并发检查与下载去重，忽略错包、负数和越界进度', async () => {
  let resolveDownload!: (receipt: UpdateReceipt) => void;
  const { controller, calls, progress } = fixture({ download: () => new Promise(resolve => { calls.push('download'); resolveDownload = resolve; }) });
  await Promise.all([controller.check(), controller.check()]); assert.equal(calls.filter(value => value === 'check').length, 1);
  const work = controller.download(); await Promise.resolve(); await controller.download(); await controller.check();
  for (const value of [{ sha256: 'b'.repeat(64), received: 1, total: 2 }, { sha256: release.sha256, received: -1, total: 2 }, { sha256: release.sha256, received: 3, total: 2 }, { sha256: release.sha256, received: 80_000_001, total: 0 }]) {
    progress({ phase: 'downloading', ...value }); assert.equal(controller.getSnapshot().progress, undefined);
  }
  progress({ sha256: release.sha256, phase: 'downloading', received: 10, total: 20 }); assert.equal(controller.getSnapshot().progress?.received, 10);
  resolveDownload({ version: release.version, sha256: release.sha256, bytes: 30 }); await work;
  assert.equal(calls.filter(value => value === 'download').length, 1);
  progress({ sha256: release.sha256, phase: 'downloading', received: 1, total: 20 }); assert.equal(controller.getSnapshot().progress?.received, 10);
});
await check('下载、订阅失败和无效回执都不能安装', async () => {
  for (const dependencies of [
    { download: async () => { throw new Error('下载超时'); } },
    { progress: async () => { throw new Error('订阅失败'); } },
    { download: async () => ({ version: 'bad', sha256: release.sha256, bytes: 30 }) },
    { download: async () => ({ version: release.version, sha256: 'bad', bytes: 30 }) },
    { download: async () => ({ version: release.version, sha256: release.sha256, bytes: 80_000_001 }) },
    { download: async () => ({ version: release.version, sha256: release.sha256, bytes: 0 }) },
  ]) {
    const { controller, calls } = fixture(dependencies);
    await controller.check(); await controller.download(); assert.equal(controller.getSnapshot().status, 'available');
    assert.ok(controller.getSnapshot().error); await controller.install(false); assert.ok(!calls.some(value => value.startsWith('install')));
  }
});
await check('取消下载丢弃晚到回执与进度并清理监听', async () => {
  let resolveDownload!: (receipt: UpdateReceipt) => void;
  const { controller, calls, progress } = fixture({ download: () => new Promise(resolve => { resolveDownload = resolve; }) });
  await controller.check(); const work = controller.download(); await Promise.resolve();
  await controller.cancel(); progress({ sha256: release.sha256, phase: 'downloading', received: 2, total: 4 });
  resolveDownload({ version: release.version, sha256: release.sha256, bytes: 30 }); await work;
  assert.equal(controller.getSnapshot().status, 'available'); assert.equal(controller.getSnapshot().receipt, undefined); assert.match(controller.getSnapshot().message, /取消/); assert.ok(calls.includes('unlisten'));
  await controller.cancel();
});
await check('下载订阅建立前取消，不会启动网络下载', async () => {
  let ready!: () => void;
  const { controller, calls } = fixture({ progress: () => new Promise(resolve => { ready = () => resolve(() => { calls.push('unlisten'); }); }) });
  await controller.check(); const work = controller.download(); await controller.cancel(); ready(); await work;
  assert.ok(!calls.includes('download')); assert.equal(controller.getSnapshot().status, 'available');
});
await check('安装助手失败保留当前程序并允许重新下载', async () => {
  const { controller } = fixture({ install: async () => { throw '助手不可用'; } });
  await controller.check(); await controller.download(); await controller.install(false);
  assert.equal(controller.getSnapshot().status, 'available'); assert.match(controller.getSnapshot().error, /助手不可用/); assert.equal(controller.getSnapshot().receipt, undefined);
});
console.log('关于页更新状态专项通过：' + checks);
await check('离开设置退订后继续后台下载，下载完成仍不自动安装', async () => {
  let finish!: (receipt: UpdateReceipt) => void;
  const { controller, calls, progress } = fixture({ download: () => new Promise(resolve => { finish = resolve; }) });
  await controller.check();
  const unsubscribe = controller.subscribe(() => {});
  const work = controller.download(); await Promise.resolve(); unsubscribe();
  progress({ sha256: release.sha256, phase: 'downloading', received: 10, total: 20 });
  assert.equal(controller.getSnapshot().progress?.received, 10);
  finish({ version: release.version, sha256: release.sha256, bytes: 30 }); await work;
  const ready = controller.getSnapshot(); await controller.check();
  assert.equal(controller.getSnapshot(), ready);
  assert.ok(!calls.some(value => value.startsWith('install')));
  await controller.cancel(); assert.equal(controller.getSnapshot().status, 'available');
  assert.equal(controller.getSnapshot().receipt, undefined);
});
await check('安装前保存失败或保存期间出现新任务均不退出且保留下载包', async () => {
  let active = false;
  for (const beforeInstall of [async () => { throw new Error('合成保存失败'); }, async () => { active = true; }]) {
    active = false;
    const { controller, calls } = fixture({ beforeInstall });
    await controller.check(); await controller.download(); await controller.install(() => active);
    assert.equal(controller.getSnapshot().status, 'ready');
    assert.ok(controller.getSnapshot().receipt); assert.ok(controller.getSnapshot().error);
    assert.ok(!calls.some(value => value.startsWith('install')));
  }
});
await check('保存期间并发确认只执行一次安装', async () => {
  let finish!: () => void;
  const { controller, calls } = fixture({ beforeInstall: () => new Promise(resolve => { finish = resolve; }) });
  await controller.check(); await controller.download();
  const work = controller.install(() => false); await controller.install(false);
  finish(); await work;
  assert.equal(calls.filter(value => value.startsWith('install')).length, 1);
});
await check('自动重连保留已下载进度且不安装，非法重连事件不会替换状态', async () => {
  let finish!: (receipt: UpdateReceipt) => void;
  const { controller, calls, progress } = fixture({ download: () => new Promise(resolve => { finish = resolve; }) });
  await controller.check(); const work = controller.download(); await Promise.resolve();
  progress({ sha256: release.sha256, phase: 'downloading', received: 10, total: 30 });
  const previous = controller.getSnapshot();
  for (const values of [{}, { retryAttempt: 0, retryLimit: 4 }, { retryAttempt: 5, retryLimit: 4 }, { retryAttempt: 1, retryLimit: 100 }]) {
    progress({ sha256: release.sha256, phase: 'retrying', received: 10, total: 30, ...values }); assert.equal(controller.getSnapshot(), previous);
  }
  progress({ sha256: release.sha256, phase: 'retrying', received: 10, total: 30, retryAttempt: 1, retryLimit: 4 });
  assert.equal(controller.getSnapshot().status, 'downloading'); assert.equal(controller.getSnapshot().progress?.received, 10);
  assert.match(controller.getSnapshot().message, /自动重连（1\/4）.*已下载位置继续/);
  finish({ version: release.version, sha256: release.sha256, bytes: 30 }); await work;
  assert.equal(controller.getSnapshot().status, 'ready'); assert.ok(!calls.some(value => value.startsWith('install')));
});

await check('用户明确丢弃旧包后重新检查，准备完成状态不会锁死在旧版本', async () => {
  let version = release.version;
  const { controller, calls } = fixture({ check: async () => {
    calls.push('check'); return { currentVersion: '0.0.0.321', config: { ...config, release: { ...release, version } }, updateAvailable: true };
  } });
  await controller.recheck(); await controller.download();
  const oldReceipt = controller.getSnapshot().receipt;
  version = '0.0.0.1000'; await controller.recheck();
  assert.equal(controller.getSnapshot().status, 'available');
  assert.equal(controller.getSnapshot().release?.version, version);
  assert.equal(controller.getSnapshot().receipt, undefined); assert.ok(oldReceipt);
  assert.equal(calls.filter(value => value === 'cancel').length, 1);
  assert.equal(calls.filter(value => value === 'check').length, 2);
  assert.equal(calls.filter(value => value === 'download').length, 1);
});

await check('丢弃更新失败保留原包；操作进行中不重复取消、检查或安装', async () => {
  const { controller, calls } = fixture({ cancel: async () => { calls.push('cancel'); throw Error('更新包暂时被占用'); } });
  await controller.check(); await controller.download(); const receipt = controller.getSnapshot().receipt;
  await controller.recheck();
  assert.equal(controller.getSnapshot().status, 'ready'); assert.equal(controller.getSnapshot().receipt, receipt);
  assert.equal(calls.filter(value => value === 'check').length, 1);
  assert.match(controller.getSnapshot().error, /占用/);
  let finish!: (receipt: UpdateReceipt) => void;
  const busy = fixture({ download: () => new Promise(resolve => { finish = resolve; }) });
  await busy.controller.check(); const download = busy.controller.download(); await Promise.resolve();
  await busy.controller.recheck(); assert.equal(busy.calls.filter(value => value === 'check').length, 1);
  assert.ok(!busy.calls.includes('cancel'));
  finish({ version: release.version, sha256: release.sha256, bytes: 30 }); await download;
});
