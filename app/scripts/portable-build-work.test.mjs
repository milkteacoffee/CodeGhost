import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { mapBuildFiles } from './portable-build-work.mjs';
import { inventory } from './portable-runtimes.mjs';
import { copyTree } from './portable-complete-package.mjs';

const evidence = resolve('../.dgb-local/release-pipeline-20261107/unit-fixtures');
await mkdir(evidence, { recursive: true });
const fixtureRoot = await realpath(evidence);

async function fixture(operation) {
  const root = await mkdtemp(join(fixtureRoot, 'work-'));
  try {
    await operation(root);
  } finally {
    assert.equal(dirname(await realpath(root)), fixtureRoot);
    await rm(root, { recursive: true, force: true });
  }
}

test('bounded file work handles empty input and preserves order with at most four workers', async () => {
  assert.deepEqual(await mapBuildFiles([], () => assert.fail('empty work must not execute')), []);
  assert.deepEqual(await mapBuildFiles([7], value => value * 2), [14]);
  let active = 0;
  let peak = 0;
  const values = Array.from({ length: 13 }, (_, index) => index);
  const results = await mapBuildFiles(values, async value => {
    active += 1;
    peak = Math.max(peak, active);
    await delay(4 - value % 4);
    active -= 1;
    return value * 2;
  });
  assert.equal(active, 0);
  assert.equal(peak, 4);
  assert.deepEqual(results, values.map(value => value * 2));
});

test('file failure stops scheduling and drains all active workers before rejecting the first error', async () => {
  const first = new Error('first fixture failure');
  const started = [];
  const settled = [];
  await assert.rejects(mapBuildFiles(Array.from({ length: 12 }, (_, index) => index), async index => {
    started.push(index);
    await delay(index === 1 ? 1 : 20);
    settled.push(index);
    if (index === 1) throw first;
    if (index === 2) throw new Error('later fixture failure');
  }), error => error === first);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.equal(settled.length, 4);
  const before = [...settled];
  await delay(25);
  assert.deepEqual(settled, before);
  let caught = false;
  try {
    await mapBuildFiles([0], () => { throw undefined; });
  } catch (error) {
    caught = true;
    assert.equal(error, undefined);
  }
  assert.equal(caught, true);
});

test('concurrent inventories and copies preserve Unicode paths, prefix, order, size and every hash', async () => {
  await fixture(async root => {
    const source = join(root, 'source');
    const destination = join(root, 'copy');
    await mkdir(join(source, '子目录 空格', 'empty'), { recursive: true });
    await writeFile(join(source, 'z.txt'), 'last');
    await writeFile(join(source, '子目录 空格', 'a.txt'), 'first');
    await writeFile(join(source, '子目录 空格', 'empty.txt'), '');
    const expected = await inventory(source);
    assert.deepEqual(expected.map(file => file.path), ['z.txt', '子目录 空格/a.txt', '子目录 空格/empty.txt']);
    assert.equal(expected[2].bytes, 0);
    assert.deepEqual(await inventory(source, '子目录 空格'), expected.slice(1));
    assert.deepEqual(await inventory(join(source, '子目录 空格', 'empty')), []);
    await copyTree(source, destination);
    assert.deepEqual(await inventory(destination), expected);
    await assert.rejects(inventory(join(root, 'missing')), /ENOENT/);
    await assert.rejects(inventory(source, '../source'), /unsafe runtime inventory path/);
  });
});

test('inventory refuses links and failed concurrent copies stop before fixture cleanup', async () => {
  await fixture(async root => {
    const source = join(root, 'source');
    const target = join(root, 'target');
    await mkdir(join(source, 'blocked'), { recursive: true });
    await mkdir(target);
    await writeFile(join(source, 'blocked', 'value.txt'), 'do not drop');
    await writeFile(join(source, 'other.txt'), 'other');
    await writeFile(join(target, 'blocked'), 'not a directory');
    await assert.rejects(copyTree(source, target), /EEXIST|ENOTDIR/);
    assert.equal(await readFile(join(target, 'blocked'), 'utf8'), 'not a directory');
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'private.txt'), 'fixture only');
    await symlink(outside, join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(inventory(source), /ordinary local path|ancestor/);
    await assert.rejects(inventory(join(source, 'link')), /ordinary local path/);
  });
});

test('inventory still refuses more than twenty thousand files before hashing the oversized tree', async () => {
  await fixture(async root => {
    await mapBuildFiles(Array.from({ length: 20001 }, (_, index) => index), async index => {
      await writeFile(join(root, 'entry-' + String(index).padStart(5, '0') + '.txt'), '');
    });
    await assert.rejects(inventory(root), /runtime file limit/);
  });
});
