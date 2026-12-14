import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCsv, encodeCsv, rowText } from '../src-tauri/src/local_tools/library/portable/runtime/csv.mjs';
import { execute } from '../src-tauri/src/local_tools/library/portable/runtime/engine.mjs';
import { sha, spec, validatePackage } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';

const BOM_BYTES = 3;
const RECORD_END_BYTES = 2;
const QUOTED_EMPTY_RECORD_BYTES = 4;
const DELIMITERS = [['comma', ','], ['semicolon', ';'], ['tab', '\t']];
const runner = fileURLToPath(new URL('../src-tauri/src/local_tools/library/portable/runtime/runner.mjs', import.meta.url));

function withFiles(action) {
  const root = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(root, 'codeghost-csv-roundtrip-'));
  try { return action(directory); }
  finally {
    const absolute = fs.realpathSync.native(directory);
    assert.equal(path.dirname(absolute), root);
    assert.ok(path.basename(absolute).startsWith('codeghost-csv-roundtrip-'));
    fs.rmSync(absolute, { recursive: true, force: true });
  }
}

function blob(blobs, text) {
  const sha256 = sha(Buffer.from(text));
  const bytes = Buffer.byteLength(text);
  blobs.set(sha256, { name: sha256 + '.csv', sha256, bytes, content: text });
  return { sha256, bytes };
}

function emptyPackage(delimiterName, delimiter) {
  const sourceId = 'a'.repeat(64);
  const contract = { schemaVersion: 1, toolId: 'empty_note', name: '空备注整理', delimiter: delimiterName,
    fields: [{ name: 'sku', kind: 'string', required: true }, { name: 'note', kind: 'string', required: false }],
    output: [{ from: 'note', to: 'note' }], filters: [], uniqueKey: ['sku'],
    policies: { unknownColumns: 'reject', invalidRows: 'fail', duplicateKeys: 'fail', blankRows: 'reject', formulaCells: 'reject' } };
  const blobs = new Map();
  const input = blob(blobs, 'sku' + delimiter + 'note\r\nA' + delimiter + '\r\n');
  const expected = blob(blobs, 'note\r\n""\r\n');
  const holdout = blob(blobs, 'sku' + delimiter + 'note\r\nB' + delimiter + '独立\r\n');
  const independent = blob(blobs, 'note\r\n独立\r\n');
  return validatePackage({ schemaVersion: 1, format: spec.format, engine: spec.engine, runtime: spec.runtime,
    license: 'UNLICENSED', sourceId, version: 1, highWatermark: 1, contract,
    lineage: [{ sourceId, parentId: null, version: 1, payloadIncluded: true }],
    cases: [
      { id: 'training', label: '制作空值', role: 'protected', originVersion: sourceId,
        inputs: [input], expected: { kind: 'output', blob: expected }, revisions: [] },
      { id: 'holdout', label: '独立保留', role: 'holdout', originVersion: sourceId,
        inputs: [holdout], expected: { kind: 'output', blob: independent }, revisions: [] },
    ], blobs: [...blobs.values()] });
}

function cli(args) {
  const result = spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(result.error, undefined);
  return result;
}

for (const [delimiterName, delimiter] of DELIMITERS) {
  test(delimiterName + ': single empty CSV values roundtrip without losing records', () => {
    const rows = [['note'], [''], ['plain'], [''], ['逗号,分号;制表\t和"换行\n']];
    const output = encodeCsv(rows, delimiter);
    assert.deepEqual(parseCsv(output, delimiter), rows);
    assert.equal(rowText([''], delimiter), '""\r\n');
    assert.equal(output.length, BOM_BYTES + rows.reduce((total, row) => total + Buffer.byteLength(rowText(row, delimiter)), 0));
    const packageItem = emptyPackage(delimiterName, delimiter);
    const result = execute(packageItem.contract, [Buffer.from('sku' + delimiter + 'note\nC' + delimiter + '\n')]);
    assert.equal(result.counts.accepted, 1);
    assert.deepEqual(parseCsv(result.output, delimiter), [['note'], ['']]);
  });

  test(delimiterName + ': multi-column empties keep existing bytes', () => {
    const rows = [['left', 'right'], ['', '']];
    const output = encodeCsv(rows, delimiter);
    assert.equal(output.toString('utf8'), '\ufeffleft' + delimiter + 'right\r\n' + delimiter + '\r\n');
    assert.deepEqual(parseCsv(output, delimiter), rows);
  });

  test(delimiterName + ': bare blank records remain rejected', () => {
    for (const value of ['note\n\n', 'note\r\n\r\n', '\nnote\n', 'note\n\nplain\n']) {
      assert.throws(() => parseCsv(Buffer.from(value), delimiter), /Blank CSV row/);
    }
    assert.deepEqual(parseCsv(Buffer.from('note\r\n""\r\n'), delimiter), [['note'], ['']]);
  });

  test(delimiterName + ': actual CLI verify and new output retain optional empty values', () => withFiles(directory => {
    const packageItem = emptyPackage(delimiterName, delimiter);
    const packagePath = path.join(directory, 'tool.cgtool.json');
    fs.writeFileSync(packagePath, JSON.stringify(packageItem));
    const originalPackage = fs.readFileSync(packagePath);
    const verified = cli(['verify', packagePath, '--allow-local']);
    assert.equal(verified.status, 0, verified.stderr);
    assert.ok(JSON.parse(verified.stdout).proofs.every(proof => proof.passed));
    const input = path.join(directory, 'new.csv');
    const source = Buffer.from('sku' + delimiter + 'note\r\nC' + delimiter + '\r\n');
    fs.writeFileSync(input, source);
    const out = path.join(directory, 'output');
    fs.mkdirSync(out);
    const args = ['run', packagePath, '--allow-local', '--input', input, '--out', out];
    const executed = cli(args);
    assert.equal(executed.status, 0, executed.stderr);
    const receipt = JSON.parse(executed.stdout);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.modelRequests, 0);
    assert.equal(receipt.counts.accepted, 1);
    const bytes = fs.readFileSync(receipt.artifact.path);
    assert.deepEqual(parseCsv(bytes, delimiter), [['note'], ['']]);
    assert.equal(sha(bytes), receipt.artifact.sha256);
    assert.deepEqual(fs.readFileSync(input), source);
    assert.deepEqual(fs.readFileSync(packagePath), originalPackage);
    assert.equal(cli(args).status, 1);
    assert.deepEqual(fs.readFileSync(receipt.artifact.path), bytes);
    const blank = path.join(directory, 'blank.csv');
    fs.writeFileSync(blank, 'sku' + delimiter + 'note\r\n\r\n');
    const rejectedOut = path.join(directory, 'rejected');
    fs.mkdirSync(rejectedOut);
    const rejected = cli(['run', packagePath, '--allow-local', '--input', blank, '--out', rejectedOut]);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Blank CSV row/);
    assert.deepEqual(fs.readdirSync(rejectedOut), []);
  }));
}

test('4 MiB boundary counts quoted empty record bytes exactly', () => {
  for (const [, delimiter] of DELIMITERS) {
    const rows = Array.from({ length: spec.outputBytes / spec.fieldBytes - 1 }, () => ['x'.repeat(spec.fieldBytes)]);
    const occupied = BOM_BYTES + rows.reduce((total, row) => total + Buffer.byteLength(rowText(row, delimiter)), 0);
    const remaining = spec.outputBytes - occupied - RECORD_END_BYTES - QUOTED_EMPTY_RECORD_BYTES;
    assert.ok(remaining <= spec.fieldBytes);
    rows.push(['x'.repeat(remaining)], ['']);
    const output = encodeCsv(rows, delimiter);
    assert.equal(output.length, spec.outputBytes);
    assert.deepEqual(parseCsv(output, delimiter), rows);
    rows.at(-2)[0] += 'x';
    assert.throws(() => encodeCsv(rows, delimiter), /CSV output bytes/);
  }
});
