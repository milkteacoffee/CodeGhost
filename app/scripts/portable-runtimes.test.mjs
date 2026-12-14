import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cabEntries, crc32, downloadRuntimes, extractArchive, fileHash, inventory, readLock, requiredRuntimeFiles, safePath, sourceUrl, stageRuntimes, verifyPublisher, verifyRuntimeDirectory } from './portable-runtimes.mjs';
import { assembleCompletePackage, createZip, verifyZip } from './portable-complete-package.mjs';
import { probeRuntimeTools } from './portable-runtime-probe.mjs';

const base = fileURLToPath(new URL('../.dgb-local/runtime-tests/', import.meta.url));
await mkdir(base, { recursive: true });
async function fixture(run) {
  const root = await mkdtemp(join(base, 'case-'));
  try { return await run(root); }
  finally { assert.equal(dirname(root), resolve(base)); await rm(root, { recursive: true, force: true }); }
}
function cab(names) {
  const namesBytes = names.map(name => Buffer.from(name + String.fromCharCode(0)));
  const length = 36 + namesBytes.reduce((total, name) => total + 16 + name.length, 0);
  const bytes = Buffer.alloc(length); bytes.write('MSCF'); bytes.writeUInt32LE(length, 8); bytes.writeUInt32LE(36, 16);
  bytes.writeUInt16LE(1, 26); bytes.writeUInt16LE(names.length, 28);
  let cursor = 36;
  for (const name of namesBytes) { name.copy(bytes, cursor + 16); cursor += 16 + name.length; }
  return bytes;
}

test('只锁定 Node 与 WebView2 官方归档，Agent 不强制捆绑 Python', async () => {
  const lock = await readLock();
  assert.equal(lock.exeBudgetBytes, 58000000);
  assert.deepEqual(new Set(lock.components.map(item => item.id)), new Set(['webview2', 'node']));
  assert.equal(requiredRuntimeFiles.some(path => /python|pip|venv/i.test(path)), false);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  for (const [id, url] of [['node', 'http://nodejs.org/a'], ['node', 'https://nodejs.org.evil/a'], ['node', 'https://nodejs.org/a?q=1'],
    ['python', 'https://api.nuget.org/a'],
    ['webview2', 'https://user:pass@msedge.sf.dl.delivery.mp.microsoft.com/a'], ['other', 'https://nodejs.org/a']]) {
    assert.throws(() => sourceUrl(id, url));
  }
});

test('跨平台路径合同拒绝穿越、ADS、保留名称及大小写歧义来源', () => {
  for (const value of ['', '.', '..', '../x', 'a/../x', '/root', 'C:/a', 'a//b', 'a/NUL.txt', 'com¹', 'lpt9.js', 'a.', 'a ', 'a?b', 'a|b', 'a<b', 'a*b', 'a/b/', 'x'.repeat(241)]) {
    assert.equal(safePath(value), false, value);
  }
  assert.equal(safePath('a' + String.fromCharCode(92) + 'b'), false);
  assert.equal(safePath('a' + String.fromCharCode(0) + 'b'), false);
  assert.equal(safePath('目录 空格/node_modules/a.js'), true);
});

test('ZIP 真实压缩、指纹回读与安全解压保留 Unicode 和参数文件', async () => fixture(async root => {
  const input = join(root, 'input'); await mkdir(join(input, 'tools/目录'), { recursive: true });
  await writeFile(join(input, 'tools/目录/a.txt'), 'actual bytes 中文');
  await writeFile(join(input, 'tools/empty'), '');
  const files = await inventory(input), output = join(root, 'actual.zip');
  const result = await createZip(input, output, files);
  assert.equal(result.sha256, await fileHash(output));
  const zipBytes = await readFile(output);
  assert.deepEqual(verifyZip(zipBytes, files), { files: 2, status: 'passed' });
  assert.throws(() => verifyZip(Buffer.alloc(3), files));
  assert.throws(() => verifyZip(zipBytes, []), /entry count/);
  assert.throws(() => verifyZip(zipBytes, files.map(file => ({ ...file, sha256: '0'.repeat(64) }))), /fingerprint/);
  assert.throws(() => verifyZip(zipBytes, files.map(file => ({ ...file, path: file.path + 'x' }))), /fingerprint/);
  const entries = (await import('./portable-runtimes.mjs')).zipEntries(await readFile(output));
  assert.deepEqual(entries.map(item => item.path), files.map(item => item.path));
  const extracted = join(root, 'extracted'); await mkdir(extracted);
  await assert.rejects(extractArchive(output, { format: 'zip', id: 'node', prefix: 'other' }, extracted), /prefix mismatch/);
  assert.deepEqual(await readdir(extracted), []);
  await extractArchive(output, { format: 'zip', id: 'node', prefix: 'tools' }, extracted);
  assert.deepEqual(await inventory(extracted), files);
  await assert.rejects(createZip(input, output, files), /EEXIST/);
  await assert.rejects(createZip(input, join(root, 'small.zip'), files, 30), /safety limit/);
  assert.equal((await readdir(root)).includes('small.zip'), false);
  await writeFile(join(input, 'tools/empty'), 'changed');
  await assert.rejects(createZip(input, join(root, 'changed.zip'), files), /changed/);
}));

test('ZIP 修改头、加密、链接、重名、CRC 与压缩数据均不静默接受', async () => fixture(async root => {
  const { zipEntries } = await import('./portable-runtimes.mjs');
  const input = join(root, 'input'); await mkdir(input); await writeFile(join(input, 'a.txt'), 'aaa');
  const zip = join(root, 'good.zip'); await createZip(input, zip, await inventory(input));
  const original = await readFile(zip), end = original.length - 22, central = original.readUInt32LE(end + 16);
  for (const mutate of [bytes => bytes.fill(0, end, end + 4), bytes => bytes.writeUInt16LE(1, end + 4),
    bytes => bytes.writeUInt16LE(1, central + 8), bytes => bytes.writeUInt16LE(99, central + 10),
    bytes => bytes.writeUInt32LE(0xa0000000, central + 38), bytes => bytes.writeUInt32LE(0xfffffff0, central + 42),
    bytes => bytes.write('..txt', central + 46), bytes => bytes.writeUInt32LE(512000001, central + 24)]) {
    const bytes = Buffer.from(original); mutate(bytes); assert.throws(() => zipEntries(bytes));
  }
  assert.throws(() => zipEntries(Buffer.alloc(0)));
  const corrupt = Buffer.from(original); corrupt.writeUInt32LE(0, central + 16); const broken = join(root, 'crc.zip'); await writeFile(broken, corrupt);
  const extracted = join(root, 'crc-output'); await mkdir(extracted);
  await assert.rejects(extractArchive(broken, { id: 'node', prefix: 'a.txt', format: 'zip' }, extracted), /CRC/);
  await assert.rejects(createZip(input, join(root, 'case.zip'), [{ path: 'a.txt' }, { path: 'A.txt' }]), /collision/);
  await assert.rejects(createZip(input, join(root, 'unsafe.zip'), [{ path: '../a' }]), /unsafe/);
}));

test('CAB 文件表拒绝分卷、截断、穿越、ADS、重复和文件目录碰撞', () => {
  assert.deepEqual(cabEntries(cab(['root/a', 'root/b'])).map(item => item.path), ['root/a', 'root/b']);
  for (const names of [['../escape'], ['C:/escape'], ['a:stream'], ['a', 'A'], ['a', 'a/b'], ['NUL']]) assert.throws(() => cabEntries(cab(names)));
  for (const mutate of [bytes => bytes.writeUInt16LE(1, 34), bytes => bytes.writeUInt16LE(1, 30),
    bytes => bytes.writeUInt32LE(bytes.length + 1, 8), bytes => bytes.writeUInt32LE(999999, 16), bytes => bytes.writeUInt16LE(2, 44)]) {
    const bytes = cab(['root/a']); mutate(bytes); assert.throws(() => cabEntries(bytes));
  }
  assert.throws(() => cabEntries(Buffer.alloc(3)));
});

test('下载失败、超量、取消、损坏缓存及并发写入不生成可信归档', async () => fixture(async root => {
  const failure = await mkdir(join(root, 'failure')).then(() => join(root, 'failure'));
  await assert.rejects(downloadRuntimes(failure, { fetchImpl: async () => new Response('', { status: 503 }) }), /download failed/);
  await assert.rejects(downloadRuntimes(failure, { fetchImpl: async () => new Response('short') }), /integrity/);
  const lock = await readLock();
  await assert.rejects(downloadRuntimes(failure, { fetchImpl: async () => new Response(Buffer.alloc(lock.components[0].bytes + 1)) }), /exceeds pinned size/);
  await assert.rejects(downloadRuntimes(failure, { fetchImpl: async () => ({ ok: true, body: null }) }), /download failed/);
  const cancel = new AbortController();
  await assert.rejects(downloadRuntimes(failure, { signal: cancel.signal, fetchImpl: async () => ({ ok: true, body: {
    async *[Symbol.asyncIterator]() { yield Buffer.from('partial'); cancel.abort(new Error('midstream cancelled')); yield Buffer.from('never accepted'); },
  } }) }), /midstream cancelled/);
  await assert.rejects(downloadRuntimes(failure, { signal: AbortSignal.abort(), fetchImpl: () => assert.fail('不得请求') }));
  assert.deepEqual(await readdir(failure), []);
  const corrupt = join(failure, lock.components[0].sha256 + '.zip');
  await writeFile(corrupt, 'broken');
  await assert.rejects(downloadRuntimes(failure, { fetchImpl: () => assert.fail('损坏缓存不能联网覆盖') }), /checksum/);
  const concurrent = join(root, 'concurrent');
  const results = await Promise.allSettled([1, 2].map(() => downloadRuntimes(concurrent, { fetchImpl: async () => new Response('short') })));
  assert.ok(results.every(item => item.status === 'rejected'));
  assert.deepEqual(await readdir(concurrent), []);
}));

test('固定来源重定向逐项拒绝且不请求镜像、不泄露地址、不生成缓存', async () => fixture(async root => {
  const lock = await readLock();
  for (const status of [300, 301, 302, 303, 304, 305, 307, 308, 399]) {
    const cache = join(root, String(status));
    const calls = [];
    let cancelled = 0;
    await assert.rejects(downloadRuntimes(cache, { fetchImpl: async (url, options) => {
      calls.push({ url: String(url), redirect: options.redirect });
      return { status, ok: false, headers: new Headers({ location: 'https://user:private-token@mirror.invalid/archive?key=private-query' }),
        body: { async cancel() { cancelled++; } } };
    } }), error => {
      assert.match(error.message, new RegExp(`refused redirect: ${lock.components[0].id}.*HTTP ${status}`));
      assert.match(error.message, /no redirect or mirror was followed/);
      assert.doesNotMatch(error.message, /private-token|private-query|mirror\.invalid/);
      return true;
    });
    assert.deepEqual(calls, [{ url: lock.components[0].url, redirect: 'manual' }]);
    assert.equal(cancelled, 1);
    assert.deepEqual(await readdir(cache), []);
  }
  const followed = join(root, 'already-followed');
  await assert.rejects(downloadRuntimes(followed, { fetchImpl: async () => ({ status: 200, ok: true, redirected: true, body: null }) }), /refused redirect/);
  assert.deepEqual(await readdir(followed), []);
}));

test('网络失败标明固定组件与禁止镜像回退，保留用户取消原因', async () => fixture(async root => {
  const failure = new Error('private request details');
  await assert.rejects(downloadRuntimes(join(root, 'network'), { fetchImpl: async () => { throw failure; } }), error => {
    assert.match(error.message, /runtime download failed: node \(nodejs\.org\)/);
    assert.match(error.message, /automatic mirror fallback is disabled/);
    assert.doesNotMatch(error.message, /private request details/);
    assert.equal(error.cause, failure);
    return true;
  });
  const controller = new AbortController();
  const reason = new Error('approved download cancelled');
  await assert.rejects(downloadRuntimes(join(root, 'cancelled'), { signal: controller.signal, fetchImpl: async () => {
    controller.abort(reason);
    throw new Error('transport aborted');
  } }), error => error === reason);
  assert.deepEqual(await readdir(join(root, 'network')), []);
  assert.deepEqual(await readdir(join(root, 'cancelled')), []);
}));

async function runtimeFixture(root) {
  const lock = await readLock();
  for (const path of requiredRuntimeFiles) {
    await mkdir(dirname(join(root, 'runtimes', path)), { recursive: true });
    await writeFile(join(root, 'runtimes', path), 'local integrity fixture');
  }
  const files = (await inventory(join(root, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path }));
  const manifest = { schemaVersion: 1, platform: lock.platform, components: lock.components.map(item => ({ id: item.id, version: item.version, sourceUrl: item.url, archiveSha256: item.sha256, license: item.license })), files };
  await writeFile(join(root, 'portable-runtime.json'), JSON.stringify(manifest));
  return manifest;
}

test('完整运行时指纹拒绝清单、组件、额外文件与缺失文件篡改', async () => fixture(async root => {
  const manifest = await runtimeFixture(root), files = manifest.files;
  const save = value => writeFile(join(root, 'portable-runtime.json'), JSON.stringify(value));
  assert.equal((await verifyRuntimeDirectory(root)).files, files.length);
  await assert.rejects(probeRuntimeTools(root, join(root, 'nested-workspace')), /fresh sibling/);
  const probe = join(dirname(root), 'probe-' + basename(root));
  try {
    await assert.rejects(probeRuntimeTools(root, probe), /probe failed/);
    const records = JSON.parse(await readFile(join(probe, 'probe-results.json'), 'utf8'));
    assert.equal(records.results.length, 1); assert.equal(records.results[0].label, 'node-version');
  } finally { await rm(probe, { recursive: true, force: true }); }
  for (const changed of [{ ...manifest, schemaVersion: 2 }, { ...manifest, platform: 'linux-x64' }, { ...manifest, extra: true },
    { ...manifest, components: [] }, { ...manifest, components: manifest.components.toReversed() }, { ...manifest, files: [] }]) {
    await save(changed); await assert.rejects(verifyRuntimeDirectory(root), /manifest|pinned|fingerprint/);
  }
  await save(manifest); await writeFile(join(root, 'runtimes/node/extra.dll'), 'extra');
  await assert.rejects(verifyRuntimeDirectory(root), /fingerprint/); await rm(join(root, 'runtimes/node/extra.dll'));
  await writeFile(join(root, 'runtimes/node/LICENSE'), 'changed'); await assert.rejects(verifyRuntimeDirectory(root), /fingerprint/);
  await rm(join(root, 'runtimes/node/LICENSE')); await assert.rejects(verifyRuntimeDirectory(root), /required files/);
}));

test('缓存准备失败保留失败且清理唯一临时目录，不调用未验证工具', async () => fixture(async root => {
  await assert.rejects(stageRuntimes(join(root, 'missing-cache'), join(root, 'runtime')), /ENOENT/);
  assert.deepEqual(await readdir(root), []);
  await mkdir(join(root, 'occupied')); await assert.rejects(stageRuntimes(root, join(root, 'occupied')), /already exists/);
  await writeFile(join(root, 'node.exe'), 'not a trusted executable');
  await assert.rejects(verifyPublisher(root, (await readLock()).components[0]), /publisher/);
}));

test('两组件完整清单拒绝重新夹带 Python 组件或文件', async () => fixture(async root => {
  const manifest = await runtimeFixture(root);
  await writeFile(join(root, 'portable-runtime.json'), JSON.stringify({ ...manifest,
    components: [...manifest.components, { ...manifest.components[0], id: 'python' }] }));
  await assert.rejects(verifyRuntimeDirectory(root), /invalid runtime manifest/);
  await mkdir(join(root, 'runtimes/python'));
  await writeFile(join(root, 'runtimes/python/python.exe'), 'not part of the Node-only distribution');
  const files = (await inventory(join(root, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path }));
  await writeFile(join(root, 'portable-runtime.json'), JSON.stringify({ ...manifest, files }));
  await assert.rejects(verifyRuntimeDirectory(root), /required files|expanded size/);
}));

test('Node-only 探针夹具仅验证 Node/npm/npx，不要求或注入 Python', async () => fixture(async root => {
  const runtime = join(root, 'runtime'); await mkdir(runtime); await runtimeFixture(runtime);
  const workspace = join(root, 'workspace'), calls = [];
  const result = await probeRuntimeTools(runtime, workspace, { spawnImpl(program, args, options) {
    calls.push({ program, args, environment: options.env });
    if (args[0] === '-e') writeFileSync(join(options.cwd, 'node-output.txt'), 'actual node output');
    if (args.includes('run')) writeFileSync(join(options.cwd, 'npm-output.txt'), 'actual npm output');
    return { status: 0, stdout: 'fixture output', stderr: '' };
  } });
  assert.deepEqual(result.results.map(record => record.label), ['node-version', 'npm-version', 'node-file-roundtrip', 'npm-offline-project-script', 'npx-version']);
  assert.equal(result.releaseAccepted, false);
  assert.equal(result.desktop, 'not_run');
  assert.equal('pythonVersion' in result, false);
  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.equal(call.program, join(runtime, 'runtimes/node/node.exe'));
    assert.doesNotMatch(call.environment.PATH, /python/i);
    assert.equal(Object.keys(call.environment).some(name => /^(PYTHON|PIP)/.test(name)), false);
  }
  assert.equal((await inventory(join(runtime, 'runtimes'))).some(file => file.path.startsWith('python/')), false);
}));

test('库存拒绝 junction，完整包拒绝未知位置和缺少来源身份', async () => fixture(async root => {
  const outside = join(root, 'outside'), container = join(root, 'container'); await mkdir(outside); await mkdir(container);
  const link = join(container, 'link'); await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(inventory(container), /ordinary|link/);
  await rm(link);
  await assert.rejects(assembleCompletePackage(root, outside, join(root, 'output'), { commit: 'a'.repeat(40), sha256: 'b'.repeat(64), files: 1 }), /isolated/);
  await assert.rejects(verifyRuntimeDirectory(root), /ENOENT/);
}));

test('命令行无效参数与独立发布状态保持失败封闭', async () => {
  const script = fileURLToPath(new URL('./portable-runtimes.mjs', import.meta.url));
  for (const args of [[], ['wrong', 'x'], ['verify', 'x', 'extra'], ['stage', 'x']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true }); assert.notEqual(result.status, 0);
  }
  const source = await readFile(resolve('package-portable.ps1'), 'utf8');
  assert.match(source, /CODEGHOST_COMPLETE_RUNTIME_MANIFEST/);
  assert.match(source, /portable-complete-package\.mjs/);
  assert.match(source, /releaseAccepted = \$false/);
  for (const name of ['portable-runtime-probe.mjs', 'portable-complete-package.mjs']) {
    const script = fileURLToPath(new URL('./' + name, import.meta.url));
    for (const args of [[], ['missing', 'missing-workspace'], ['a', 'b', 'extra']]) {
      assert.equal(spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true }).status, 1);
    }
  }
});
