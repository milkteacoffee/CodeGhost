import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha, validatePackage } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';

const runner = fileURLToPath(new URL('../src-tauri/src/local_tools/library/portable/runtime/runner.mjs', import.meta.url));
const bootstrap = "delete process.getBuiltinModule; const {run} = await import(process.argv[1]); try { console.log(JSON.stringify(run(process.argv.slice(2)))); } catch (error) { console.error(JSON.stringify({status:'failed',error:error.message,modelRequests:0})); process.exitCode=1; }";

function withFiles(action) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'codeghost-node-compat-'));
  try { return action(directory); }
  finally {
    const absolute = fs.realpathSync.native(directory);
    assert.equal(path.dirname(absolute), parent);
    assert.ok(path.basename(absolute).startsWith('codeghost-node-compat-'));
    fs.rmSync(absolute, { recursive: true, force: true });
  }
}

function packageItem() {
  const sourceId = 'c'.repeat(64);
  const blobs = new Map();
  const blob = content => {
    const bytes = Buffer.byteLength(content);
    const sha256 = sha(Buffer.from(content));
    blobs.set(sha256, { name: sha256 + '.csv', sha256, bytes, content });
    return { sha256, bytes };
  };
  const input = blob('sku,note\r\nA,\r\n');
  const expected = blob('note\r\n""\r\n');
  const holdout = blob('sku,note\r\nB,独立\r\n');
  const independent = blob('note\r\n独立\r\n');
  const contract = { schemaVersion: 1, toolId: 'node-compat', name: '兼容性合成样本', delimiter: 'comma',
    fields: [{ name: 'sku', kind: 'string', required: true }, { name: 'note', kind: 'string', required: false }],
    output: [{ from: 'note', to: 'note' }], filters: [], uniqueKey: ['sku'],
    policies: { unknownColumns: 'reject', invalidRows: 'fail', duplicateKeys: 'fail', blankRows: 'reject', formulaCells: 'reject' } };
  return validatePackage({ schemaVersion: 1, format: 'codeghost-open-tool-v1', engine: 'csv-rules-v1',
    runtime: 'node-22-or-24-builtins-v1', license: 'UNLICENSED', sourceId, version: 1, highWatermark: 1, contract,
    lineage: [{ sourceId, parentId: null, version: 1, payloadIncluded: true }],
    cases: [
      { id: 'training', label: '制作', role: 'protected', originVersion: sourceId, inputs: [input], expected: { kind: 'output', blob: expected }, revisions: [] },
      { id: 'holdout', label: '独立', role: 'holdout', originVersion: sourceId, inputs: [holdout], expected: { kind: 'output', blob: independent }, revisions: [] },
    ], blobs: [...blobs.values()] });
}

function fixture(directory, included = true) {
  const value = packageItem();
  const samples = path.join(directory, 'samples');
  fs.mkdirSync(samples);
  for (const blob of value.blobs) {
    fs.writeFileSync(path.join(samples, blob.name), blob.content);
    if (!included) blob.content = null;
  }
  const packagePath = path.join(directory, 'tool.cgtool.json');
  fs.writeFileSync(packagePath, JSON.stringify(value));
  const input = path.join(directory, 'new.csv');
  fs.writeFileSync(input, 'sku,note\r\nC,\r\n');
  return { packagePath, input, samples, originalPackage: fs.readFileSync(packagePath), originalInput: fs.readFileSync(input) };
}

function cli(mode, args, prefix = bootstrap) {
  const options = mode === 'native' ? [runner, ...args]
    : ['--input-type=module', '-e', prefix, pathToFileURL(runner).href, ...args];
  const result = spawnSync(process.execPath, options, { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(result.error, undefined);
  return result;
}

function success(result, status) {
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, status);
  return receipt;
}

function failure(result, expected) {
  assert.equal(result.status, 1, result.stdout);
  const receipt = JSON.parse(result.stderr);
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.modelRequests, 0);
  assert.match(receipt.error, expected);
}

for (const mode of ['native', 'without-getBuiltinModule']) {
  test(mode + ': inspect and independent verify stay read-only', () => withFiles(directory => {
    const sample = fixture(directory);
    const inspected = success(cli(mode, ['inspect', sample.packagePath]), 'review_only');
    assert.equal(inspected.packageSha256, sha(sample.originalPackage));
    const verified = success(cli(mode, ['verify', sample.packagePath, '--allow-local']), 'locally_verified');
    assert.equal(verified.modelRequests, 0);
    assert.ok(verified.proofs.every(proof => proof.passed));
    assert.deepEqual(fs.readFileSync(sample.packagePath), sample.originalPackage);
    assert.deepEqual(fs.readFileSync(sample.input), sample.originalInput);
  }));

  test(mode + ': three new batches retain exact output and reject overwrite', () => withFiles(directory => {
    const sample = fixture(directory);
    for (let batch = 0; batch < 3; batch += 1) {
      const out = path.join(directory, 'output-' + batch);
      fs.mkdirSync(out);
      const args = ['run', sample.packagePath, '--allow-local', '--input', sample.input, '--out', out];
      const result = success(cli(mode, args), 'succeeded');
      assert.deepEqual(result.counts, { processed: 1, accepted: 1, rejected: 0, skipped: 0 });
      assert.equal(result.modelRequests, 0);
      const bytes = fs.readFileSync(result.artifact.path);
      assert.deepEqual(bytes, Buffer.from('\ufeffnote\r\n""\r\n'));
      assert.equal(result.artifact.sha256, sha(bytes));
      failure(cli(mode, args), /Output directory must be empty/);
      assert.deepEqual(fs.readFileSync(result.artifact.path), bytes);
    }
    assert.deepEqual(fs.readFileSync(sample.packagePath), sample.originalPackage);
    assert.deepEqual(fs.readFileSync(sample.input), sample.originalInput);
  }));

  test(mode + ': authorization, duplicate input and invalid data still fail closed', () => withFiles(directory => {
    const sample = fixture(directory);
    const out = path.join(directory, 'output');
    fs.mkdirSync(out);
    failure(cli(mode, ['run', sample.packagePath, '--input', sample.input, '--out', out]), /Explicit --allow-local/);
    failure(cli(mode, ['run', sample.packagePath, '--allow-local', '--input', sample.input, '--input', sample.input, '--out', out]), /Duplicate input/);
    const bad = path.join(directory, 'bad.csv');
    fs.writeFileSync(bad, 'sku,note\r\n,invalid\r\n');
    failure(cli(mode, ['run', sample.packagePath, '--allow-local', '--input', bad, '--out', out]), /Batch rejected/);
    assert.deepEqual(fs.readdirSync(out), []);
    assert.deepEqual(fs.readFileSync(sample.packagePath), sample.originalPackage);
    assert.deepEqual(fs.readFileSync(sample.input), sample.originalInput);
  }));

  test(mode + ': omitted samples require exact local rebinding', () => withFiles(directory => {
    const sample = fixture(directory, false);
    failure(cli(mode, ['verify', sample.packagePath, '--allow-local']), /Missing data/);
    const verified = success(cli(mode, ['verify', sample.packagePath, '--allow-local', '--samples', sample.samples]), 'locally_verified');
    assert.ok(verified.proofs.every(proof => proof.passed));
    const out = path.join(directory, 'rebound-output');
    fs.mkdirSync(out);
    const result = success(cli(mode, ['run', sample.packagePath, '--allow-local', '--samples', sample.samples, '--input', sample.input, '--out', out]), 'succeeded');
    assert.equal(result.modelRequests, 0);
    const blobPath = path.join(sample.samples, fs.readdirSync(sample.samples)[0]);
    fs.appendFileSync(blobPath, 'tampered');
    failure(cli(mode, ['verify', sample.packagePath, '--allow-local', '--samples', sample.samples]), /identity mismatch/);
    assert.deepEqual(fs.readFileSync(sample.packagePath), sample.originalPackage);
  }));
}

test('unsupported major remains rejected without installing a fallback', () => withFiles(directory => {
  const sample = fixture(directory);
  const unsupported = "Object.defineProperty(process.versions,'node',{value:'20.0.0'}); " + bootstrap;
  failure(cli('without-getBuiltinModule', ['inspect', sample.packagePath], unsupported), new RegExp('Only existing compatible Node 22/24 supported'));
}));
