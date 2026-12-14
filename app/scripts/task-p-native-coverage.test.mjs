import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { REQUIRED_NATIVE_FILES, evaluateNativeCoverage } from './task-p-native-coverage.mjs';

const root = resolve('src-tauri/src');
const script = fileURLToPath(new URL('./task-p-native-coverage.mjs', import.meta.url));
const evidenceRoot = resolve('../.dgb-local');
const summary = () => ({
  lines: { count: 10, covered: 9, percent: 1 },
  functions: { count: 10, covered: 9, percent: 1 },
  branches: { count: 10, covered: 8, percent: 1 },
  regions: { count: 20, covered: 20, percent: 100 },
});
const fixture = () => ({
  type: 'llvm.coverage.json.export', version: '3.0.1',
  data: [{ files: REQUIRED_NATIVE_FILES.map(file => ({
    filename: join(root, file), summary: summary(),
    branches: [[1, 1, 1, 2, 1, 1, 0, 0, 4], [2, 1, 2, 2, 1, 1, 0, 0, 4], [3, 1, 3, 2, 1, 1, 0, 0, 4],
      [4, 1, 4, 2, 1, 1, 0, 0, 4], [5, 1, 5, 2, 0, 0, 0, 0, 4]],
  })) }],
});

test('真实计数在 90/90/80 精确边界通过，不信任 export 的 percent 字段', () => {
  const result = evaluateNativeCoverage(fixture(), root);
  assert.equal(result.passed, true);
  assert.equal(result.releaseAccepted, false);
  assert.equal(result.files.length, 5);
  assert.equal(result.files[0].metrics.lines.percent, 90);
  assert.equal(result.files[0].metrics.branches.percent, 80);
});

test('任何核心模块的行、函数或分支低于门槛都会失败', () => {
  for (const name of ['lines', 'functions', 'branches']) {
    const document = fixture();
    document.data[0].files[1].summary[name].covered--;
    const result = evaluateNativeCoverage(document, root);
    assert.equal(result.passed, false);
    assert.ok(result.files[1].reasons.some(reason => reason.includes(name)));
  }
});

test('零分母和 region 全绿不能冒充已经测得真实 branch', () => {
  const document = fixture();
  for (const name of ['lines', 'functions', 'branches']) {
    document.data[0].files[0].summary[name] = { count: 0, covered: 0, percent: 100 };
  }
  document.data[0].files[0].branches = [];
  const result = evaluateNativeCoverage(document, root);
  assert.equal(result.passed, false);
  assert.equal(result.files[0].metrics.branches.percent, null);
  assert.equal(result.files[0].reasons.filter(reason => reason.includes('分母')).length, 3);
  assert.ok(result.files[0].reasons.some(reason => reason.includes('region')));
});

test('原始 true/false 边必须与 summary 完全一致', () => {
  const document = fixture();
  document.data[0].files[0].branches[0][5] = 0;
  assert.equal(evaluateNativeCoverage(document, root).passed, false);
  document.data[0].files[0].branches = undefined;
  assert.equal(evaluateNativeCoverage(document, root).passed, false);
});

test('泛型实例按同一源码坐标合并，仍必须匹配 LLVM 官方汇总', () => {
  const document = fixture();
  const file = document.data[0].files[0];
  file.branches.push([...file.branches[0]]);
  assert.equal(evaluateNativeCoverage(document, root).passed, true);
  file.branches.push([5, 1, 5, 2, 1, 1, 0, 0, 4]);
  assert.equal(evaluateNativeCoverage(document, root).passed, false);
});

test('不能省略模块、仅凭文件名套用别的源码或重复同一模块', () => {
  const missing = fixture(); missing.data[0].files.pop();
  assert.throws(() => evaluateNativeCoverage(missing, root), /缺失或重复/);
  const duplicate = fixture(); duplicate.data[0].files.push(duplicate.data[0].files[0]);
  assert.throws(() => evaluateNativeCoverage(duplicate, root), /缺失或重复/);
  assert.throws(() => evaluateNativeCoverage(fixture(), resolve('another/src')), /缺失或重复/);
});

test('拒绝缺字段、负数、非整数、计数倒挂及无效原始分支', () => {
  for (const value of [undefined, { count: -1, covered: 0 }, { count: 1, covered: 2 }, { count: 1.5, covered: 1 }]) {
    const document = fixture(); document.data[0].files[0].summary.lines = value;
    assert.throws(() => evaluateNativeCoverage(document, root), /指标无效/);
  }
  for (const branch of [null, [1, 2], [1, 1, 1, 2, -1, 1, 0, 0, 4], [1, 1, 1, 2, 0.5, 1, 0, 0, 4]]) {
    const document = fixture(); document.data[0].files[0].branches[0] = branch;
    assert.throws(() => evaluateNativeCoverage(document, root), /分支计数无效/);
  }
  for (const document of [null, {}, { type: 'other', data: [] }, { type: 'llvm.coverage.json.export', data: [] },
    { type: 'llvm.coverage.json.export', data: [{ files: null }] },
    { type: 'llvm.coverage.json.export', data: [{ files: [] }, { files: [] }] }]) {
    assert.throws(() => evaluateNativeCoverage(document, root), /LLVM/);
  }
});

test('CLI 成功、失败与不覆盖证据约束均有非模糊退出码', async () => {
  await mkdir(evidenceRoot, { recursive: true });
  const directory = await mkdtemp(join(evidenceRoot, 'task-p-native-coverage-test-'));
  assert.ok(directory.startsWith(evidenceRoot + sep));
  try {
    const input = join(directory, 'export.json');
    const output = join(directory, 'report.json');
    await writeFile(input, JSON.stringify(fixture()));
    const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
    const passed = run([input, root, output]);
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).passed, true);
    assert.equal(run([input, root, output]).status, 1);
    assert.equal(run([input, root, input]).status, 1);
    assert.equal(run([]).status, 1);
    const failed = fixture(); failed.data[0].files[0].summary.lines.covered = 0;
    await writeFile(input, JSON.stringify(failed));
    const failedOutput = join(directory, 'failed.json');
    assert.equal(run([input, root, failedOutput]).status, 1);
    assert.equal(JSON.parse(await readFile(failedOutput, 'utf8')).passed, false);
    await writeFile(input, '{');
    assert.equal(run([input, root, join(directory, 'invalid.json')]).status, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
