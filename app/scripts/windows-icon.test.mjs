import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { verifyWindowsIcon } from './windows-icon.mjs';

function fixture(resourceId = 32512, language = 1033, imageLanguage = language) {
  const sizes = [16, 32, 256];
  const ico = Buffer.alloc(6 + sizes.length * 16 + sizes.length * 8);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(sizes.length, 4);
  const group = Buffer.alloc(6 + sizes.length * 14);
  ico.copy(group, 0, 0, 6);
  const images = new Map();
  for (const [index, size] of sizes.entries()) {
    const at = 6 + index * 16;
    ico[at] = ico[at + 1] = size & 255;
    ico.writeUInt16LE(1, at + 4);
    ico.writeUInt16LE(32, at + 6);
    ico.writeUInt32LE(8, at + 8);
    const offset = 6 + sizes.length * 16 + index * 8;
    ico.writeUInt32LE(offset, at + 12);
    ico.fill(index + 10, offset, offset + 8);
    ico.copy(group, 6 + index * 14, at, at + 12);
    group.writeUInt16LE(index + 1, 6 + index * 14 + 12);
    images.set(index + 1, new Map([[imageLanguage, ico.subarray(offset, offset + 8)]]));
  }
  const tree = new Map([[3, images], [14, new Map([[resourceId, new Map([[language, group]])]])]]);
  const data = Buffer.alloc(8192);
  const offsets = {};
  let cursor = 0;
  function serialize(node, path = '') {
    const start = cursor;
    offsets[path] = start;
    if (node instanceof Map) {
      cursor += 16 + node.size * 8;
      data.writeUInt16LE(node.size, start + 14);
      let index = 0;
      for (const [id, child] of node) {
        const at = start + 16 + index++ * 8;
        data.writeUInt32LE(id, at);
        const target = serialize(child, path + '/' + id);
        data.writeUInt32LE(target + (child instanceof Map ? 0x80000000 : 0), at + 4);
      }
    } else {
      cursor += 16;
      const payload = cursor;
      offsets[path + '/pixels'] = payload;
      node.copy(data, payload);
      cursor = (cursor + node.length + 3) & ~3;
      data.writeUInt32LE(4096 + payload, start);
      data.writeUInt32LE(node.length, start + 4);
    }
    return start;
  }
  serialize(tree);
  const exe = Buffer.alloc(512 + cursor);
  exe.write('MZ');
  exe.writeUInt32LE(64, 0x3c);
  exe.writeUInt32LE(0x4550, 64);
  exe.writeUInt16LE(0x8664, 68);
  exe.writeUInt16LE(1, 70);
  exe.writeUInt16LE(240, 84);
  const optional = 88;
  exe.writeUInt16LE(0x20b, optional);
  exe.writeUInt32LE(16, optional + 108);
  exe.writeUInt32LE(4096, optional + 128);
  exe.writeUInt32LE(cursor, optional + 132);
  const section = optional + 240;
  exe.writeUInt32LE(4096, section + 12);
  exe.writeUInt32LE(cursor, section + 16);
  exe.writeUInt32LE(512, section + 20);
  data.copy(exe, 512, 0, cursor);
  return { exe, ico, offsets, group: 512 + offsets['/14/' + resourceId + '/' + language + '/pixels'] };
}

test('verifies every small, taskbar and 256px frame in inner and outer executable resources', () => {
  for (const resourceId of [32512, 1]) {
    const input = fixture(resourceId);
    const result = verifyWindowsIcon(input.exe, input.ico, resourceId);
    assert.equal(result.status, 'passed');
    assert.equal(result.resourceId, resourceId);
    assert.equal(result.languages, 1);
    assert.deepEqual(result.frames.map(frame => frame.width), [16, 32, 256]);
    assert.ok(result.frames.every(frame => frame.bytes === 8 && frame.sha256.length === 64));
  }
  const neutral = fixture(1, 1033, 0);
  assert.equal(verifyWindowsIcon(neutral.exe, neutral.ico, 1).status, 'passed');
  const normalized = fixture();
  for (let index = 0; index < normalized.ico.readUInt16LE(4); index++) normalized.ico.writeUInt16LE(0, 10 + index * 16);
  assert.equal(verifyWindowsIcon(normalized.exe, normalized.ico, 32512).status, 'passed');
});

test('rejects absent, modified, wrongly sized or mislinked icon resources', () => {
  const mutations = [
    input => input.exe.writeUInt32LE(15, 512 + 24),
    input => input.exe.writeUInt16LE(1, input.group),
    input => input.exe.writeUInt16LE(2, input.group + 2),
    input => input.exe.writeUInt16LE(2, input.group + 4),
    input => input.exe.writeUInt32LE(33, 512 + input.offsets['/14/32512/1033'] + 4),
    input => { input.exe[input.group + 6] = 24; },
    input => input.exe.writeUInt16LE(55, input.group + 18),
    input => { input.exe[512 + input.offsets['/3/1/1033/pixels']] ^= 1; },
    input => input.exe.writeUInt32LE(0x80000000, 512 + input.offsets['/14/32512'] + 20),
    input => input.exe.writeUInt32LE(1031, 512 + input.offsets['/3/1'] + 16),
    input => input.exe.writeUInt32LE(0, 512 + input.offsets['/3/1/1033'] + 4),
    input => input.exe.writeUInt32LE(0xffffffff, 512 + input.offsets['/3/1/1033']),
    input => input.exe.writeUInt32LE(0, 512 + 20),
  ];
  for (const mutate of mutations) {
    const input = fixture();
    mutate(input);
    assert.throws(() => verifyWindowsIcon(input.exe, input.ico, 32512), /Windows icon verification/);
  }
  const missing = fixture(1);
  assert.throws(() => verifyWindowsIcon(missing.exe, missing.ico, 32512), /resource 32512/);
});

test('refuses truncated, malformed or out-of-section PE structures', () => {
  const valid = fixture();
  for (const length of [0, 63, 80, 300, 511, valid.exe.length - 1]) {
    assert.throws(() => verifyWindowsIcon(valid.exe.subarray(0, length), valid.ico, 32512));
  }
  for (const [offset, value, width] of [[0, 0, 2], [0x3c, 0xffffffff, 4], [64, 0, 4], [68, 0x14c, 2],
    [70, 0, 2], [70, 97, 2], [84, 32, 2], [88, 0x10b, 2], [196, 2, 4], [216, 0, 4],
    [220, 0, 4], [220, 32_000_001, 4], [512 + 14, 0, 2], [512 + 14, 4097, 2],
    [512 + 20, 0xffffffff, 4], [328 + 20, 0xffffffff, 4]]) {
    const exe = Buffer.from(valid.exe);
    exe[width === 2 ? 'writeUInt16LE' : 'writeUInt32LE'](value, offset);
    assert.throws(() => verifyWindowsIcon(exe, valid.ico, 32512), 'malformed PE at ' + offset);
  }
});

test('rejects malformed ICO, missing required resolutions and invalid resource IDs', () => {
  const input = fixture();
  for (const resourceId of [0, -1, 65536, NaN, 1.5, '1']) {
    assert.throws(() => verifyWindowsIcon(input.exe, input.ico, resourceId), /resource ID/);
  }
  for (const [offset, value, width] of [[0, 1, 2], [2, 2, 2], [4, 0, 2], [4, 65, 2],
    [9, 1, 1], [10, 2, 2], [14, 0, 4], [18, 0, 4], [18, 0xffffffff, 4], [6, 24, 1], [22, 24, 1]]) {
    const ico = Buffer.from(input.ico);
    ico[width === 1 ? 'writeUInt8' : width === 2 ? 'writeUInt16LE' : 'writeUInt32LE'](value, offset);
    assert.throws(() => verifyWindowsIcon(input.exe, ico, 32512));
  }
  for (const length of [0, 5, 6, input.ico.length - 1]) {
    assert.throws(() => verifyWindowsIcon(input.exe, input.ico.subarray(0, length), 32512));
  }
});

test('CLI fails closed and build scripts gate both executable layers before candidate assembly', async () => {
  const root = resolve('../.dgb-local/windows-icon-tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, '含空格 icons-'));
  try {
    const input = fixture();
    const executable = join(directory, 'CodeGhost.exe');
    const icon = join(directory, 'icon.ico');
    await writeFile(executable, input.exe);
    await writeFile(icon, input.ico);
    const run = args => spawnSync(process.execPath, [resolve('scripts/windows-icon.mjs'), ...args],
      { encoding: 'utf8', timeout: 10000, windowsHide: true });
    const passed = run([executable, icon, '32512']);
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(JSON.parse(passed.stdout).status, 'passed');
    for (const args of [[], [executable, icon, '1'], [executable, icon, '32512', 'extra'],
      [join(directory, 'missing.exe'), icon, '32512']]) assert.notEqual(run(args).status, 0);
    const inner = await readFile(resolve('package-portable.ps1'), 'utf8');
    const outer = await readFile(resolve('package-single-file.ps1'), 'utf8');
    assert.match(inner, /windows-icon\.mjs.*\$taskBuiltExe.*icon\.ico.*32512/);
    assert.match(outer, /windows-icon\.mjs.*codeghost-portable\.exe.*CODEGHOST_SFX_ICON.*1/);
    assert.ok(inner.indexOf('windows-icon.mjs') < inner.indexOf("$taskBuildInfo.status = 'candidate-built'"));
    assert.ok(outer.indexOf('windows-icon.mjs') < outer.indexOf("$taskFinishArguments = @('finish'"));
    assert.match(inner, /Inner Windows icon verification failed/);
    assert.match(outer, /Launcher Windows icon verification failed/);
  } finally {
    assert.ok(relative(root, directory).startsWith('含空格 icons-'));
    await rm(directory, { recursive: true, force: true });
  }
});
