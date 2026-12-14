import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadRuntimes, inventory, readLock, requiredRuntimeFiles, stageRuntimes, verifyRuntimeDirectory } from './portable-runtimes.mjs';
import { portableInstructions, portableProfile, profileForSchema, verifyPortableDescriptor } from './portable-windows-profile.mjs';

const base = fileURLToPath(new URL('../.dgb-local/windows-profile-tests/', import.meta.url));
await mkdir(base, { recursive: true });

async function fixture(run) {
  const root = await mkdtemp(join(base, 'case-'));
  try { return await run(root); }
  finally { assert.equal(dirname(root), resolve(base)); await rm(root, { recursive: true, force: true }); }
}

async function systemFixture(root) {
  const lock = await readLock();
  for (const path of requiredRuntimeFiles.filter(path => path.startsWith('node/'))) {
    const target = join(root, 'runtimes', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, 'synthetic pinned inventory, not a real runtime');
  }
  const manifest = { schemaVersion: 2, platform: lock.platform,
    components: lock.components.filter(item => item.id === 'node').map(item => ({ id: item.id, version: item.version,
      sourceUrl: item.url, archiveSha256: item.sha256, license: item.license })),
    files: (await inventory(join(root, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path })) };
  await writeFile(join(root, 'portable-runtime.json'), JSON.stringify(manifest));
  return manifest;
}

test('标准 Win10/11 包与离线包使用独立清单，未知模式不降级', () => {
  assert.equal(profileForSchema(1).name, 'offline');
  assert.equal(profileForSchema(2).name, 'windows-system');
  assert.deepEqual(portableProfile('windows-system').components, ['node']);
  assert.deepEqual(portableProfile('offline').components, ['webview2', 'node']);
  for (const value of [0, 3, '2', null, undefined]) assert.throws(() => profileForSchema(value), /invalid runtime manifest/);
  assert.throws(() => portableProfile('linux'), /unknown portable/);
  for (const profile of [portableProfile('offline'), portableProfile('windows-system')]) {
    const instructions = portableInstructions(profile);
    assert.match(instructions, /Windows 10 \/ Windows 11 x64/);
    assert.match(instructions, /完整解压/);
    assert.match(instructions, /模型连接仍需自行配置/);
  }
  assert.match(portableInstructions(portableProfile('windows-system')), /不是所有 Windows 10\/11 设备都有/);
  assert.match(portableInstructions(portableProfile('offline')), /不回退系统 WebView2/);
});

test('标准包只保留锁定 Node，不能通过改清单版本冒充完整离线包', async () => fixture(async root => {
  const manifest = await systemFixture(root);
  const checked = await verifyRuntimeDirectory(root);
  assert.equal(checked.profile, 'windows-system');
  assert.equal(checked.schemaVersion, 2);
  assert.equal(checked.releaseAccepted, false);
  for (const changed of [{ ...manifest, schemaVersion: 1 }, { ...manifest, schemaVersion: 3 },
    { ...manifest, components: [] }, { ...manifest, components: [{ ...manifest.components[0], version: '25.0.0' }] },
    { ...manifest, files: [] }, { ...manifest, extra: true }]) {
    await writeFile(join(root, 'portable-runtime.json'), JSON.stringify(changed));
    await assert.rejects(verifyRuntimeDirectory(root), /manifest|pinned|fingerprint/);
  }
}));

test('标准包不允许夹带未受信 WebView，也不忽略 Node 文件篡改', async () => fixture(async root => {
  await systemFixture(root);
  const nodeLicense = join(root, 'runtimes/node/LICENSE');
  const original = await readFile(nodeLicense);
  await writeFile(nodeLicense, 'tampered');
  await assert.rejects(verifyRuntimeDirectory(root), /fingerprint/);
  await writeFile(nodeLicense, original);
  await mkdir(join(root, 'runtimes/webview2'));
  await writeFile(join(root, 'runtimes/webview2/msedgewebview2.exe'), 'untrusted file');
  await assert.rejects(verifyRuntimeDirectory(root), /required files|expanded size/);
}));

test('标准和离线原生锚不可混用，也不接受无 CLI 或已代签候选', () => {
  const runtime = { schemaVersion: 2, sha256: 'a'.repeat(64) };
  const descriptor = { schemaVersion: 1, platform: 'windows-x64', portable: true, complete: false,
    webviewMode: 'system-evergreen', nativeCliRuntime: true, manifestSha256: runtime.sha256, releaseAccepted: false };
  assert.doesNotThrow(() => verifyPortableDescriptor(descriptor, runtime, 'windows-x64'));
  for (const changed of [{ complete: true }, { portable: false }, { webviewMode: 'bundled-fixed' }, { platform: 'windows-arm64' },
    { schemaVersion: 2 }, { nativeCliRuntime: false }, { manifestSha256: 'b'.repeat(64) }, { releaseAccepted: true }]) {
    assert.throws(() => verifyPortableDescriptor({ ...descriptor, ...changed }, runtime, 'windows-x64'), /different builds/);
  }
  assert.throws(() => verifyPortableDescriptor(descriptor, { ...runtime, schemaVersion: 1 }, 'windows-x64'), /different builds/);
  assert.doesNotThrow(() => verifyPortableDescriptor({ ...descriptor, complete: true, webviewMode: 'bundled-fixed' },
    { ...runtime, schemaVersion: 1 }, 'windows-x64'));
});

test('标准包 staging 拒绝未知模式和缺失缓存，不借用系统或现有目录补齐', async () => fixture(async root => {
  await assert.rejects(stageRuntimes(root, join(root, 'invalid'), 'automatic'), /unknown portable/);
  await assert.rejects(stageRuntimes(join(root, 'missing'), join(root, 'output'), 'windows-system'), /ENOENT/);
  await mkdir(join(root, 'occupied'));
  await assert.rejects(stageRuntimes(root, join(root, 'occupied'), 'windows-system'), /already exists/);
}));

test('维护者下载未知模式时不发请求，标准模式网络失败不降级镜像', async () => fixture(async root => {
  let requests = 0;
  const fetchImpl = async () => { requests++; throw new Error('synthetic transport failure'); };
  await assert.rejects(downloadRuntimes(root, { profile: 'automatic', fetchImpl }), /unknown portable/);
  assert.equal(requests, 0);
  await assert.rejects(downloadRuntimes(root, { profile: 'windows-system', fetchImpl }), /node \(nodejs\.org\)/);
  assert.equal(requests, 1);
}));
