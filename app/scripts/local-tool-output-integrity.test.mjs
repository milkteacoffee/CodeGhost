import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { samplePackage } from './local-tool-transfer-runtime.fixture.mjs';
import { writeNew } from '../src-tauri/src/local_tools/library/portable/runtime/files.mjs';
import { sha } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';

const runtime = new URL('../src-tauri/src/local_tools/library/portable/runtime/', import.meta.url);
const runner = fileURLToPath(new URL('runner.mjs', runtime));
const writer = fileURLToPath(new URL('files.mjs', runtime));
const probe = fileURLToPath(new URL('./local-tool-output-integrity.fixture.mjs', import.meta.url));
const evidence = fileURLToPath(new URL('../../.dgb-local/local-tool-output-integrity/', import.meta.url));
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

function invoke(value, options) {
  const operation = options.operation ?? 'run';
  const entry = operation === 'run' ? runner : writer;
  const child = spawnSync(process.execPath, [probe, operation, entry, value.packagePath, value.input,
    value.out, options.mode, options.phase ?? 'sync'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.ifError(child.error);
  return child;
}

function failed(child, mutationApplied = true) {
  assert.equal(child.status, 1, child.stdout || child.stderr);
  assert.equal(child.stdout, '', 'failure must not publish a success receipt');
  const receipt = JSON.parse(child.stderr);
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.modelRequests, 0);
  assert.equal(receipt.mutationApplied, mutationApplied);
  assert.match(receipt.error, mutationApplied
    ? /Output (readback|changed after readback)/ : /Unsupported output integrity probe/);
}

for (const [name, bytes] of [
  ['CSV', Buffer.from('\ufeffid\r\n1\r\n')],
  ['binary', Buffer.from([0, 255, 13, 10, 0])],
  ['empty', Buffer.alloc(0)],
]) {
  test(name + ' create-only output has an exact full-file hash and length', () => {
    const value = fixture();
    try {
      const receipt = writeNew(value.out, 'result.csv', bytes);
      assert.deepEqual(fs.readFileSync(receipt.path), bytes);
      assert.equal(fs.statSync(receipt.path).size, bytes.length);
      assert.equal(receipt.bytes, bytes.length);
      assert.equal(receipt.sha256, sha(bytes));
    } finally { cleanup(value); }
  });
}

test('normal actual CLI result matches the entire on-disk file, not just a prefix', () => {
  const value = fixture();
  try {
    const child = spawnSync(process.execPath, [runner, 'run', value.packagePath, '--allow-local',
      '--input', value.input, '--out', value.out], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const receipt = JSON.parse(child.stdout);
    const bytes = fs.readFileSync(receipt.artifact.path);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.modelRequests, 0);
    assert.equal(receipt.counts.accepted, 1);
    assert.equal(receipt.artifact.bytes, bytes.length);
    assert.equal(receipt.artifact.sha256, sha(bytes));
    assert.deepEqual(fs.readdirSync(value.out), ['result.csv']);
  } finally { cleanup(value); }
});

for (const mode of ['append', 'truncate', 'overwrite']) {
  for (const phase of ['sync', 'read', 'final-stat']) {
    test('actual CLI rejects ' + mode + ' at ' + phase + ' without a false artifact', () => {
      const value = fixture();
      try {
        failed(invoke(value, { mode, phase }));
        assert.deepEqual(fs.readdirSync(value.out), [], 'only the confirmed own output is removed');
      } finally { cleanup(value); }
    });
  }
}

test('unpinned writer also rejects extra bytes and retains unrelated existing files', () => {
  const value = fixture();
  try {
    const unrelated = path.join(value.out, 'unrelated.txt');
    fs.writeFileSync(unrelated, 'keep foreign file');
    failed(invoke(value, { operation: 'writer', mode: 'append' }));
    assert.deepEqual(fs.readdirSync(value.out), ['unrelated.txt']);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep foreign file');
  } finally { cleanup(value); }
});

test('pre-existing output is neither overwritten nor deleted on create-only failure', () => {
  const value = fixture();
  try {
    const target = path.join(value.out, 'result.csv');
    const previous = Buffer.from('keep previous result');
    fs.writeFileSync(target, previous);
    assert.throws(() => writeNew(value.out, 'result.csv', source), /EEXIST/);
    assert.deepEqual(fs.readFileSync(target), previous);
  } finally { cleanup(value); }
});

for (const options of [{ mode: 'unknown' }, { mode: 'append', phase: 'unknown' }]) {
  test('unsupported probe arguments do not fabricate an applied mutation: ' + JSON.stringify(options), () => {
    const value = fixture();
    try {
      failed(invoke(value, options), false);
      assert.deepEqual(fs.readdirSync(value.out), []);
    } finally { cleanup(value); }
  });
}
