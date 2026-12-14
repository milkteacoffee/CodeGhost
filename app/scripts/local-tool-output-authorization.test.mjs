import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { samplePackage } from './local-tool-transfer-runtime.fixture.mjs';
import { safePath, writeNew } from '../src-tauri/src/local_tools/library/portable/runtime/files.mjs';
import { sha } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';

const runner = fileURLToPath(new URL(
  '../src-tauri/src/local_tools/library/portable/runtime/runner.mjs', import.meta.url,
));
const probe = fileURLToPath(new URL('./local-tool-output-authorization.fixture.mjs', import.meta.url));
const evidence = fileURLToPath(new URL('../../.dgb-local/local-tool-output-authorization/', import.meta.url));
const source = Buffer.from('sku,warehouse,quantity\n0077,Z,0\n');
fs.mkdirSync(evidence, { recursive: true });
function fixture() {
  const root = fs.mkdtempSync(path.join(evidence, 'test-'));
  const packagePath = path.join(root, 'tool.cgtool.json');
  const input = path.join(root, 'input.csv');
  const out = path.join(root, 'out');
  const packageBytes = Buffer.from(JSON.stringify(samplePackage()));
  fs.writeFileSync(packagePath, packageBytes);
  fs.writeFileSync(input, source);
  fs.mkdirSync(out);
  return { root, packagePath, input, out, packageBytes };
}
function cleanup(value) {
  try {
    assert.deepEqual(fs.readFileSync(value.input), source);
    assert.deepEqual(fs.readFileSync(value.packagePath), value.packageBytes);
  } finally {
    const root = fs.realpathSync.native(value.root);
    const allowed = fs.realpathSync.native(evidence) + path.sep;
    assert.ok(root.startsWith(allowed) && path.basename(root).startsWith('test-'), 'cleanup scope');
    fs.rmSync(root, { recursive: true, force: true });
  }
}
function invoke(value, mode, phase = 'scan:1') {
  const child = spawnSync(process.execPath, [probe, runner, value.packagePath, value.input, value.out, mode, phase], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.ifError(child.error);
  return child;
}
function failed(child, message) {
  assert.equal(child.status, 1, child.stdout || child.stderr);
  assert.equal(child.stdout, '', 'failure must not publish a success receipt');
  const receipt = JSON.parse(child.stderr);
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.modelRequests, 0);
  assert.equal(receipt.mutationApplied, true);
  assert.match(receipt.error, message);
  return receipt;
}
function foreignFile(out) {
  assert.equal(fs.readFileSync(path.join(out, 'unrelated.txt'), 'utf8'), 'keep foreign file');
}

test('unchanged authorized empty directory succeeds with the actual CLI and accurate artifact hash', () => {
  const value = fixture();
  try {
    const child = spawnSync(process.execPath, [runner, 'run', value.packagePath, '--allow-local',
      '--input', value.input, '--out', value.out], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const receipt = JSON.parse(child.stdout);
    const output = fs.readFileSync(receipt.artifact.path);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.modelRequests, 0);
    assert.equal(receipt.counts.accepted, 1);
    assert.equal(receipt.artifact.sha256, sha(output));
    assert.equal(receipt.artifact.bytes, output.length);
    assert.match(output.toString('utf8'), /0077,Z,0/);
    assert.deepEqual(fs.readdirSync(value.out), ['result.csv']);
  } finally { cleanup(value); }
});

for (const mode of ['populate', 'replace', 'replace-empty']) {
  test('initial empty-directory grant cannot survive ' + mode, () => {
    const value = fixture();
    try {
      failed(invoke(value, mode), /Output directory (identity changed|must be empty)/);
      assert.deepEqual(fs.readdirSync(value.out), mode === 'replace-empty' ? [] : ['unrelated.txt']);
      if (mode !== 'replace-empty') foreignFile(value.out);
      if (mode !== 'populate') assert.deepEqual(fs.readdirSync(value.out + '-original'), []);
    } finally { cleanup(value); }
  });
}

for (const phase of ['scan:2', 'scan:3', 'sync']) {
  test('late foreign content at ' + phase + ' fails and removes only its own result', () => {
    const value = fixture();
    try {
      failed(invoke(value, 'populate', phase), /Output directory contents changed/);
      foreignFile(value.out);
      assert.deepEqual(fs.readdirSync(value.out), ['unrelated.txt']);
    } finally { cleanup(value); }
  });
}

test('late directory replacement reports incomplete cleanup and preserves replacement files', () => {
  const value = fixture();
  try {
    const receipt = failed(invoke(value, 'replace', 'scan:2'), /cleanup incomplete/);
    assert.ok(receipt.causes.some(message => /Output directory changed/.test(message)));
    foreignFile(value.out);
    assert.deepEqual(fs.readdirSync(value.out + '-original'), []);
    assert.equal(fs.statSync(path.join(value.out, 'result.csv')).size, 0);
    assert.deepEqual(fs.readdirSync(value.out), ['result.csv', 'unrelated.txt']);
  } finally { cleanup(value); }
});

test('pinned writer rejects a replacement even when the replacement directory is still empty', () => {
  const value = fixture();
  try {
    const authorized = safePath(value.out, true);
    fs.renameSync(value.out, value.out + '-original');
    fs.mkdirSync(value.out);
    assert.throws(() => writeNew(value.out, 'result.csv', Buffer.from('own'), authorized.metadata),
      /Output directory identity changed/);
    assert.deepEqual(fs.readdirSync(value.out), []);
    assert.deepEqual(fs.readdirSync(value.out + '-original'), []);
  } finally { cleanup(value); }
});

test('pinned writer rejects foreign content before creating a file', () => {
  const value = fixture();
  try {
    const authorized = safePath(value.out, true);
    fs.writeFileSync(path.join(value.out, 'unrelated.txt'), 'keep foreign file');
    assert.throws(() => writeNew(value.out, 'result.csv', Buffer.from('own'), authorized.metadata),
      /Output directory must be empty/);
    foreignFile(value.out);
    assert.deepEqual(fs.readdirSync(value.out), ['unrelated.txt']);
  } finally { cleanup(value); }
});

test('existing result is never overwritten or removed', () => {
  const value = fixture();
  try {
    fs.writeFileSync(path.join(value.out, 'result.csv'), 'previous result');
    const child = spawnSync(process.execPath, [runner, 'run', value.packagePath, '--allow-local',
      '--input', value.input, '--out', value.out], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.match(JSON.parse(child.stderr).error, /Output directory must be empty/);
    assert.equal(fs.readFileSync(path.join(value.out, 'result.csv'), 'utf8'), 'previous result');
  } finally { cleanup(value); }
});

test('low-level create-only writer retains its existing unpinned contract', () => {
  const value = fixture();
  try {
    fs.writeFileSync(path.join(value.out, 'unrelated.txt'), 'keep foreign file');
    const output = Buffer.from('own');
    const receipt = writeNew(value.out, 'result.csv', output);
    assert.deepEqual(fs.readFileSync(receipt.path), output);
    assert.equal(receipt.sha256, sha(output));
    foreignFile(value.out);
  } finally { cleanup(value); }
});
