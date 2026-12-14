import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inventoryPortableArtifact, verifyPortableArtifact } from './portable-artifact-identity.mjs';

const SCRIPT = fileURLToPath(new URL('./portable-artifact-identity.mjs', import.meta.url));
const RUNTIME = 'resources/app/';
const MANIFEST = RUNTIME + 'portable-runtime-manifest.json';
const CONTENT = Buffer.from('synthetic executable, never run');
const DIGEST = createHash('sha256').update(CONTENT).digest('hex');

async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function fixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'codeghost-artifact-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, '候选 package');
  await write(root, 'CodeGhost.exe', CONTENT);
  await write(root, 'candidate.json', JSON.stringify({
    releaseAccepted: false,
    status: 'candidate-built',
    sourceCommit: 'a'.repeat(40),
    sourceSha256: 'b'.repeat(64),
    sourceFiles: 17,
    sha256: DIGEST,
    bytes: CONTENT.length,
    runtimeFiles: 1,
    buildProfile: 'release',
    nativeCliRuntime: true,
    executable: join(root, 'CodeGhost.exe'),
    runtime: join(root, 'resources/app'),
  }));
  await write(root, MANIFEST, JSON.stringify({ schemaVersion: 1, files: ['src/api/headless.ts'] }));
  await write(root, RUNTIME + 'src/api/headless.ts', 'export const synthetic = true;\n');
  await write(root, RUNTIME + 'node_modules/fixture/index.js', 'export const dependency = true;\n');
  await write(root, RUNTIME + 'package.json', '{"type":"module"}\n');
  await write(root, RUNTIME + 'tsconfig.json', '{}\n');
  return { directory, root };
}

async function editJson(root, path, transform) {
  const data = JSON.parse(await readFile(join(root, path), 'utf8'));
  await write(root, path, JSON.stringify(transform(data)));
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
}

test('完整指纹确定、只读、相对路径且不晋级发布，移动拷贝不跟随旧绝对路径', async context => {
  const { root, directory } = await fixture(context);
  const before = await readFile(join(root, 'candidate.json'));
  const result = await inventoryPortableArtifact(root);
  assert.match(result.identitySha256, /^[a-f0-9]{64}$/);
  assert.equal(result.files.length, 7);
  assert.ok(result.files.some(file => file.path.endsWith('node_modules/fixture/index.js')));
  assert.ok(result.files.some(file => file.path === 'candidate.json'));
  assert.equal(result.releaseAccepted, false);
  assert.equal(result.status, 'partial');
  assert.equal(result.sourceRecorded, true);
  assert.equal(result.sourceVerified, false);
  assert.equal(result.scope, 'artifact-content-only');
  assert.equal(result.candidate.source.files, 17);
  assert.equal(result.candidate.nativeCliRuntime, true);
  assert.equal(JSON.stringify(result).includes(directory), false);
  assert.ok(result.limits.some(limit => limit.includes('replacing both')));
  assert.deepEqual(await inventoryPortableArtifact(root), result);
  assert.deepEqual(await readFile(join(root, 'candidate.json')), before);
  assert.equal((await verifyPortableArtifact(root, result.identitySha256.toUpperCase())).identitySha256,
    result.identitySha256);
  const relocated = join(directory, 'moved copy');
  await cp(root, relocated, { recursive: true });
  await rm(root, { recursive: true });
  assert.equal((await verifyPortableArtifact(relocated, result.identitySha256)).identitySha256, result.identitySha256);
  assert.equal((await readdir(directory)).length, 1);
});

test('旧候选缺少源码标识时仍可盘点，但不捏造源码追溯或编译证明', async context => {
  const { root } = await fixture(context);
  await editJson(root, 'candidate.json', metadata => ({
    releaseAccepted: false, sha256: metadata.sha256.toUpperCase(), bytes: metadata.bytes,
  }));
  const result = await inventoryPortableArtifact(root);
  assert.equal(result.candidate.source, null);
  assert.equal(result.candidate.nativeCliRuntime, null);
  assert.equal(result.candidate.buildProfile, null);
  assert.equal(result.sourceRecorded, false);
  assert.equal(result.sourceVerified, false);
});

test('BOM元数据可读，声明的外部EXE和runtime路径不会被打开', async context => {
  const { root } = await fixture(context);
  await editJson(root, 'candidate.json', metadata => ({ ...metadata,
    executable: 'Z:/never-open/private.exe', runtime: 'Z:/never-open/user-profile',
  }));
  await write(root, 'candidate.json', '\uFEFF' + await readFile(join(root, 'candidate.json'), 'utf8'));
  const result = await inventoryPortableArtifact(root);
  assert.equal(result.candidate.executableSha256, DIGEST);
});

test('EXE替换、runtime混包、依赖篡改、增删及元数据变化不能通过旧指纹', async context => {
  for (const path of ['CodeGhost.exe', RUNTIME + 'src/api/headless.ts',
    RUNTIME + 'node_modules/fixture/index.js', 'candidate.json']) {
    await context.test(path, async child => {
      const { root } = await fixture(child);
      const original = await inventoryPortableArtifact(root);
      if (path === 'CodeGhost.exe') await write(root, path, Buffer.alloc(CONTENT.length, 88));
      else if (path === 'candidate.json') await editJson(root, path, value => ({ ...value, status: 'changed' }));
      else await write(root, path, 'changed');
      await assert.rejects(() => verifyPortableArtifact(root, original.identitySha256), /mismatch/);
    });
  }
  await context.test('额外依赖也进入指纹', async child => {
    const { root } = await fixture(child);
    const original = await inventoryPortableArtifact(root);
    await write(root, RUNTIME + 'node_modules/fixture/extra.json', '{}');
    await assert.rejects(() => verifyPortableArtifact(root, original.identitySha256), /fingerprint mismatch/);
  });
  await context.test('删除依赖不能通过旧指纹', async child => {
    const { root } = await fixture(child);
    const original = await inventoryPortableArtifact(root);
    await rm(join(root, RUNTIME + 'node_modules/fixture/index.js'));
    await assert.rejects(() => verifyPortableArtifact(root, original.identitySha256), /fingerprint mismatch/);
  });
  await context.test('同时重写EXE与自报元数据仍不能通过外部旧指纹', async child => {
    const { root } = await fixture(child);
    const original = await inventoryPortableArtifact(root);
    const changed = Buffer.alloc(CONTENT.length, 89);
    await write(root, 'CodeGhost.exe', changed);
    await editJson(root, 'candidate.json', value => ({ ...value,
      sha256: createHash('sha256').update(changed).digest('hex'),
    }));
    assert.notEqual((await inventoryPortableArtifact(root)).identitySha256, original.identitySha256);
    await assert.rejects(() => verifyPortableArtifact(root, original.identitySha256), /fingerprint mismatch/);
  });
});

test('缺失、错误布局及未列入runtime的源文件失败封闭', async context => {
  for (const path of ['candidate.json', 'CodeGhost.exe', MANIFEST, RUNTIME + 'src/api/headless.ts']) {
    await context.test('missing ' + path, async child => {
      const { root } = await fixture(child);
      await rm(join(root, path));
      await assert.rejects(() => inventoryPortableArtifact(root), /missing|mismatch/);
    });
  }
  for (const path of ['unexpected.txt', RUNTIME + 'src/unlisted.ts', RUNTIME + '.env',
    RUNTIME + 'node_modules/fixture/.env.local']) {
    await context.test('unexpected ' + path, async child => {
      const { root } = await fixture(child);
      await write(root, path, 'opaque synthetic marker');
      await assert.rejects(() => inventoryPortableArtifact(root), /unexpected|unlisted|unsafe/);
    });
  }
});

test('runtime清单的schema、重复、越界与无效路径被拒绝', async context => {
  const cases = [null, {}, { schemaVersion: 2, files: ['src/api/headless.ts'] },
    { schemaVersion: 1, files: [] }, { schemaVersion: 1, files: 'not-array' },
    ...['../outside', '/absolute', 'C:/outside', 'src\\outside', 'src//empty', 'src/./dot',
      'src/../outside', 'src/name.', 'src/name ', 'src/NUL.txt', 'node_modules/fixture/index.js', 42]
      .map(path => ({ schemaVersion: 1, files: [path] })),
    { schemaVersion: 1, files: ['src/api/headless.ts', 'SRC/API/HEADLESS.TS'] }];
  for (const [index, value] of cases.entries()) {
    await context.test('manifest ' + index, async child => {
      const { root } = await fixture(child);
      await write(root, MANIFEST, JSON.stringify(value));
      await assert.rejects(() => inventoryPortableArtifact(root), /invalid|unsafe|outside|duplicate/);
    });
  }
});

test('候选元数据的未验收状态、EXE与源码标识、大小及runtime数量有严格边界', async context => {
  const cases = [null, [], { releaseAccepted: true }, { releaseAccepted: undefined },
    { sha256: 'invalid' }, { sha256: [DIGEST] }, { bytes: 0 }, { bytes: -1 }, { bytes: 58000001 },
    { bytes: CONTENT.length + 1 }, { runtimeFiles: 2 }, { nativeCliRuntime: 'true' },
    { buildProfile: 'debug' }, { sourceCommit: undefined }, { sourceCommit: ['a'.repeat(40)] },
    { sourceSha256: 'short' }, { sourceFiles: 0 }, { sourceFiles: 1.5 }];
  for (const [index, change] of cases.entries()) {
    await context.test('metadata ' + index, async child => {
      const { root } = await fixture(child);
      await editJson(root, 'candidate.json', metadata => change === null || Array.isArray(change)
        ? change : { ...metadata, ...change });
      await assert.rejects(() => inventoryPortableArtifact(root), /metadata|unaccepted|mismatch|profile/);
    });
  }
});

test('无效或超大JSON不回显输入，缺少独立指纹时不能核验', async context => {
  const { root } = await fixture(context);
  for (const expected of [undefined, null, 42, '', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)]) {
    await assert.rejects(() => verifyPortableArtifact(root, expected), /invalid expected/);
  }
  await assert.rejects(() => verifyPortableArtifact(root, '0'.repeat(64)), /fingerprint mismatch/);
  const marker = 'PRIVATE_SYNTHETIC_MARKER';
  await write(root, 'candidate.json', '{' + marker);
  await assert.rejects(() => inventoryPortableArtifact(root), error =>
    error.message === 'invalid artifact metadata JSON' && !error.message.includes(marker));
  await write(root, 'candidate.json', ' '.repeat(1024 * 1024 + 1));
  await assert.rejects(() => inventoryPortableArtifact(root), /oversized/);
});

test('目录junction、根链接和硬链接在读取外部内容前拒绝', async context => {
  const { root, directory } = await fixture(context);
  const external = join(directory, 'outside');
  await mkdir(external);
  await write(external, 'marker.txt', 'opaque external marker');
  const linkedRoot = join(directory, 'linked-package');
  await symlink(root, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => inventoryPortableArtifact(linkedRoot), /link/);
  await symlink(external, join(root, RUNTIME + 'node_modules/external'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => inventoryPortableArtifact(root), /linked/);
  await rm(join(root, RUNTIME + 'node_modules/external'));
  await link(join(external, 'marker.txt'), join(root, RUNTIME + 'node_modules/hard-linked.txt'));
  await assert.rejects(() => inventoryPortableArtifact(root), /linked/);
  assert.equal(await readFile(join(external, 'marker.txt'), 'utf8'), 'opaque external marker');
});

test('CLI盘点和验证退出码严格，无参数、额外参数和无效路径失败', async context => {
  const { root, directory } = await fixture(context);
  const inventory = runCli(['inventory', root]);
  assert.equal(inventory.status, 0, inventory.stderr);
  const result = JSON.parse(inventory.stdout);
  const verify = runCli(['verify', root, result.identitySha256]);
  assert.equal(verify.status, 0, verify.stderr);
  for (const args of [[], ['unknown', root], ['inventory', root, 'extra'], ['verify', root],
    ['verify', root, '0'.repeat(64)], ['inventory', join(directory, 'missing')],
    ['inventory', join(root, 'CodeGhost.exe')]]) {
    const failure = runCli(args);
    assert.equal(failure.status, 1, failure.stderr);
    assert.equal(failure.stdout, '');
    assert.match(failure.stderr, /Portable artifact verification failed/);
  }
});
