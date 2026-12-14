import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { run } from '../src-tauri/src/local_tools/library/portable/runtime/runner.mjs';
import { spec, sha } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';

// Oracles are authored independently of both serializers. Never infer expected
// column order or the expected rows from either runtime's return value.
const header = 'id,item,quantity';
const revised = 'item,id,quantity';
const batches = [
  ['initial', header, 'id,item,quantity\n001,"Tea, green",3\n002,Milk,1\n', 'item,id\r\n"Tea, green",001\r\nMilk,002\r\n'],
  ['repeat', header, 'id,item,quantity\n003,Coffee,4\n004,,2\n', 'item,id\r\nCoffee,003\r\n,004\r\n'],
  ['changed', header, 'item,id,quantity\nTea,005,2\n', null],
  ['missing', header, 'id,item\n006,Milk\n', null],
  ['added', header, 'id,item,quantity,extra\n006,Milk,3,x\n', null],
  ['ragged', header, 'id,item,quantity\n006,Milk,3\n007,Tea\n', null],
  ['revised', revised, 'item,id,quantity\nTea,005,2\n', 'item,id\r\nTea,005\r\n'],
  ['regression', header, 'id,item,quantity\n008,"红\n茶",4\n', 'item,id\r\n"红\n茶",008\r\n'],
];

function tool(columns, wrong = false) {
  const blobs = [];
  const sourceId = sha(Buffer.from(columns));
  function blob(content) {
    const ref = { sha256: sha(Buffer.from(content)), bytes: Buffer.byteLength(content) };
    blobs.push({ ...ref, name: ref.sha256 + '.csv', content });
    return ref;
  }
  const cases = ['protected', 'holdout'].map((role, index) => {
    const row = columns === header ? ['101,A,1','102,B,2'] : ['A,101,1','B,102,2'];
    const result = ['A,101', wrong ? 'Z,102' : 'B,102'];
    return { id: role, label: role, role, originVersion: sourceId, revisions: [],
      inputs: [blob(columns + '\n' + row[index] + '\n')],
      expected: { kind: 'output', blob: blob('item,id\n' + result[index] + '\n') } };
  });
  return JSON.stringify({
    schemaVersion: 1, format: spec.format, engine: spec.engine, runtime: spec.runtime,
    license: 'UNLICENSED', sourceId, version: 1, highWatermark: 1,
    lineage: [{ sourceId, parentId: null, version: 1, payloadIncluded: true }],
    cases, blobs,
    contract: {
      schemaVersion: 1, toolId: 'orders', name: '订单列整理', delimiter: 'comma',
      fields: columns.split(',').map(name => ({ name, kind: 'string', required: false })),
      output: ['item','id'].map(from => ({ from, to: from })), filters: [], uniqueKey: [],
      policies: { unknownColumns: 'reject', invalidRows: 'fail', duplicateKeys: 'fail',
        blankRows: 'reject', formulaCells: 'reject' },
    },
  });
}

function fixture(t) {
  const root = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, 'cg-projection-'));
  t.after(() => {
    assert.equal(fs.realpathSync.native(dir), dir);
    assert.equal(path.dirname(dir), root);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

for (const [name, columns, raw, oracle] of batches) {
  test('portable CSV projection / ' + name, t => {
    const dir = fixture(t);
    const input = path.join(dir,'input.csv');
    const file = path.join(dir,'tool.json');
    const out = path.join(dir,'out');
    fs.mkdirSync(out);
    fs.writeFileSync(input, raw);
    fs.writeFileSync(file, tool(columns));
    const execute = () => run(['run',file,'--allow-local','--input',input,'--out',out]);
    if (oracle === null) {
      assert.throws(execute, name === 'ragged' ? /Batch rejected/ : /Header mismatch/);
      assert.deepEqual(fs.readdirSync(out), []);
    } else {
      const result = execute();
      assert.equal(result.modelRequests, 0);
      assert.equal(result.proofs.length, 2);
      assert.ok(result.proofs.every(p => p.passed));
      assert.deepEqual(fs.readFileSync(path.join(out,'result.csv')), Buffer.from('\ufeff' + oracle));
    }
    assert.equal(fs.readFileSync(input,'utf8'), raw);
  });

  const cli = process.env.CODEGHOST_CSV_TEST_EXE;
  test('public CSV projection / ' + name, { skip: !cli && 'provide absolute CODEGHOST_CSV_TEST_EXE' }, t => {
    assert.ok(path.isAbsolute(cli));
    const dir = fixture(t);
    const input = path.join(dir,'input.csv');
    const rule = path.join(dir,'columns.csv');
    fs.writeFileSync(input, raw);
    fs.writeFileSync(rule, columns + '\nitem,id\n');
    const result = spawnSync(cli,[input,'--columns',rule], { windowsHide: true, timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, oracle === null ? 1 : 0, result.stderr.toString());
    if (oracle === null) assert.match(result.stderr.toString(), name === 'ragged' ? /Column count/ : /Header changed/);
    assert.deepEqual(result.stdout, Buffer.from(oracle === null ? '' : '\ufeff' + oracle));
    assert.equal(fs.readFileSync(input,'utf8'), raw);
  });
}

test('incorrect independent sample blocks any new batch before writing', t => {
  const dir = fixture(t);
  const file = path.join(dir,'tool.json');
  const out = path.join(dir,'out');
  const input = path.join(dir,'input.csv');
  fs.mkdirSync(out);
  fs.writeFileSync(input, batches[0][2]);
  fs.writeFileSync(file, tool(header,true));
  assert.throws(() => run(['run',file,'--allow-local','--input',input,'--out',out]), /Independent local sample verification failed/);
  assert.deepEqual(fs.readdirSync(out), []);
});
