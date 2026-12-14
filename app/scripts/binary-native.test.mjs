import { runPreparedFile } from './fixtures/prepared-file.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { installGlobals } from './headless-run.mjs';
import { installNodeRuntime } from './node-command-bridge.mjs';

assert.ok(process.env.CODEGHOST_NATIVE_EXE, '必须显式选择当前源码构建的原生EXE');
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || '../.dgb-local/超越计划-第三批-20260920/任务J/native-bridge');
const workspace = join(evidence, `binary-${Date.now()}`);
await mkdir(workspace, { recursive: true });
const previousWindow = globalThis.window;
installGlobals(workspace, true);
const runtime = installNodeRuntime(workspace, true);
const readonly = installNodeRuntime(workspace, false);
const bytes = Buffer.from([0, 255, 1, 128, 0, 13, 10]);
try {
  const argumentsValue = { path: '资源/sprite.png', contentBase64: bytes.toString('base64'), workspacePath: workspace };
  const report = await runPreparedFile(runtime.invoke, 'write_binary_file', argumentsValue);
  assert.equal(report.success, true);
  assert.equal(report.data.bytes, bytes.length);
  assert.equal(report.data.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(await readFile(join(workspace, argumentsValue.path)), bytes);
  assert.ok(!JSON.stringify(report).includes(argumentsValue.contentBase64));
  await assert.rejects(runPreparedFile(readonly.invoke, 'write_binary_file', argumentsValue), /只读|写入|allow-write/);
  await assert.rejects(runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, path: '../outside.bin' }), /工作区|越界/);
  const createOnly = await runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, createOnly: true });
  assert.equal(createOnly.success, false);
  assert.deepEqual(await readFile(join(workspace, argumentsValue.path)), bytes);
  const invalid = await runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, path: 'absent/bad.bin', contentBase64: '!' });
  assert.equal(invalid.success, false);
  await assert.rejects(() => stat(join(workspace, 'absent')), { code: 'ENOENT' });
  const replacement = await runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, contentBase64: '' });
  assert.equal(replacement.data.bytes, 0);
  assert.equal((await stat(join(workspace, argumentsValue.path))).size, 0);
  await runPreparedFile(runtime.invoke, 'write_binary_file', argumentsValue);
  const checkpoint = await runtime.invoke('create_checkpoint', { workspacePath: workspace, runId: 'binary-native', paths: [argumentsValue.path, 'new.bin'] });
  assert.equal(checkpoint.fileCount, 2);
  assert.equal(checkpoint.totalBytes, bytes.length);
  await runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, contentBase64: 'AA==' });
  await runPreparedFile(runtime.invoke, 'write_binary_file', { ...argumentsValue, path: 'new.bin' });
  const restored = await runtime.invoke('restore_checkpoint', { workspacePath: workspace, runId: 'binary-native' });
  assert.deepEqual(restored.restored, [argumentsValue.path]);
  assert.deepEqual(restored.removed, ['new.bin']);
  assert.deepEqual(await readFile(join(workspace, argumentsValue.path)), bytes);
  assert.equal((await runtime.invoke('list_checkpoints', { workspacePath: workspace })).length, 1);
  await assert.rejects(() => readonly.invoke('restore_checkpoint', { workspacePath: workspace, runId: 'binary-native' }), /只读/);
  await writeFile(join(workspace, 'evidence.json'), JSON.stringify({ nativeExe: process.env.CODEGHOST_NATIVE_EXE, report,
    nativeSha256: createHash('sha256').update(await readFile(process.env.CODEGHOST_NATIVE_EXE)).digest('hex'),
    assertions: ['真实EXE桥接', '字节与指纹一致', '只读拒绝', '越界拒绝', '仅新增拒绝覆盖', '无效输入不落盘', '原子替换为空文件', '原生检查点恢复二进制原像', '回滚删除新增文件', '列出原生记录', '只读拒绝回滚'] }, null, 2));
  console.log(`PASS 原生二进制桥 ${workspace}`);
} finally {
  globalThis.window = previousWindow;
}
