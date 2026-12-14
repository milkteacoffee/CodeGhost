import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createCommandBridge, installNodeRuntime, SUPPORTED_COMMANDS } from './node-command-bridge.mjs';
import { startNativeOperation } from './native-refactor-bridge.mjs';
import { runPreparedFile } from './fixtures/prepared-file.mjs';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-plan-safety-'));
let sequence = 0;
before(() => {
  assert.ok(path.isAbsolute(process.env.CODEGHOST_NATIVE_EXE || ''), '需要当前源码构建的原生测试宿主');
  assert.ok(fs.existsSync(process.env.CODEGHOST_NATIVE_EXE));
  assert.ok(SUPPORTED_COMMANDS.includes('guarded_task_edit'));
});
after(() => {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
});

async function fixture(runtime, allowWrite = true) {
  const workspace = path.join(root, 'workspace-' + ++sequence);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'source.txt'), 'before');
  const bridge = runtime ? await installNodeRuntime(workspace, allowWrite)
    : createCommandBridge({ workspace, allowWrite });
  const invoke = (command, args) => bridge.invoke(command, { workspacePath: workspace, ...args });
  const capture = () => invoke('capture_task_snapshot', { paths: ['source.txt', 'new.bin'] });
  const edit = (snapshot, tool, arguments_, allowedPaths = ['source.txt', 'new.bin']) => {
    const parameters = { workspacePath: workspace, snapshot, allowedPaths, tool, arguments: arguments_ };
    return runtime ? runPreparedFile(bridge.invoke, 'guarded_task_edit', parameters)
      : invoke('guarded_task_edit', parameters);
  };
  return { workspace, invoke, capture, edit, bridge };
}

for (const runtime of [false, true]) {
  const label = runtime ? '安装后的Node runtime' : 'Node命令桥';
  test(label + '使用直接camelCase快照与字节SHA，完成文本和二进制保护写入', async () => {
    const row = await fixture(runtime);
    let snapshot = await row.capture();
    assert.equal(snapshot.success, undefined);
    assert.ok(snapshot.workspaceIdentity.includes('|'));
    assert.equal(snapshot.files[0].fingerprint, 'sha256:' + createHash('sha256').update('before').digest('hex'));
    assert.equal(snapshot.files[1].fingerprint, 'missing');
    assert.equal(await row.invoke('verify_task_snapshot', { snapshot }), null);
    snapshot = await row.edit(snapshot, 'write_file', { path: 'source.txt', content: 'changed' });
    snapshot = await row.edit(snapshot, 'replace_text', { path: 'source.txt', old_text: 'changed', new_text: 'final' });
    snapshot = await row.edit(snapshot, 'write_binary_file', { path: 'new.bin', content_base64: 'AP+A' });
    assert.deepEqual(fs.readFileSync(path.join(row.workspace, 'new.bin')), Buffer.from([0, 255, 128]));
    assert.equal(snapshot.files[1].fingerprint, 'sha256:' + createHash('sha256').update(Buffer.from([0, 255, 128])).digest('hex'));
    snapshot = await row.edit(snapshot, 'delete_file', { path: 'new.bin' });
    assert.equal(snapshot.files[1].fingerprint, 'missing');
    assert.equal(await row.invoke('verify_task_snapshot', { snapshot }), null);
    assert.equal(fs.readFileSync(path.join(row.workspace, 'source.txt'), 'utf8'), 'final');
    assert.equal(fs.existsSync(path.join(row.workspace, 'new.bin')), false);
  });

  test(label + '同长度同mtime外部改动必须拒绝验证与覆盖', async () => {
    const row = await fixture(runtime);
    const snapshot = await row.capture();
    const target = path.join(row.workspace, 'source.txt');
    const metadata = fs.statSync(target);
    fs.writeFileSync(target, 'others');
    fs.utimesSync(target, metadata.atime, metadata.mtime);
    await assert.rejects(row.invoke('verify_task_snapshot', { snapshot }), /冲突/);
    await assert.rejects(row.edit(snapshot, 'write_file', { path: 'source.txt', content: 'unsafe' }), /冲突/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'others');
  });

  test(label + '只读可抓取验证但参数不能提升写权限', async () => {
    const row = await fixture(runtime, false);
    const snapshot = await row.capture();
    assert.equal(await row.invoke('verify_task_snapshot', { snapshot }), null);
    await assert.rejects(row.edit(snapshot, 'write_file', { path: 'source.txt', content: 'unsafe' }), /授权/);
    await assert.rejects(row.invoke('guarded_task_edit', { snapshot, allowedPaths: ['source.txt'], allowWrite: true,
      tool: 'write_file', arguments: { path: 'source.txt', content: 'unsafe' } }), /授权/);
    assert.equal(fs.readFileSync(path.join(row.workspace, 'source.txt'), 'utf8'), 'before');
  });

  test(label + '拒绝错误快照、越界工作区和未批准路径', async () => {
    const row = await fixture(runtime);
    const snapshot = await row.capture();
    for (const invalid of [null, { workspace_identity: 'fake', files: [] },
      { ...snapshot, extra: true }, { ...snapshot, workspaceIdentity: 'fake' },
      { ...snapshot, files: [{ path: 'source.txt', fingerprint: null }] }]) {
      await assert.rejects(row.invoke('verify_task_snapshot', { snapshot: invalid }));
    }
    await assert.rejects(row.invoke('capture_task_snapshot', { workspacePath: root, paths: [] }));
    await assert.rejects(row.invoke('verify_task_snapshot', { snapshot, extra: true }));
    for (const target of ['../outside.txt', '.git/config', 'unapproved.txt']) {
      await assert.rejects(row.edit(snapshot, 'write_file', { path: target, content: 'unsafe' }));
    }
    await assert.rejects(row.edit(snapshot, 'write_file', { path: 'source.txt', content: 'unsafe' }, ['new.bin']));
    assert.equal(fs.readFileSync(path.join(row.workspace, 'source.txt'), 'utf8'), 'before');
    assert.equal(fs.existsSync(path.join(root, 'outside.txt')), false);
  });
}

test('计划写入核销后仍拒绝未知字段，拒绝后不能复用原授权', async t => {
  const { workspace, bridge, capture } = await fixture(true);
  t.after(() => bridge.close());
  const operation = 'guarded_task_edit';
  const parameters = { workspacePath: workspace, snapshot: await capture(), allowedPaths: ['source.txt'],
    tool: 'write_file', arguments: { path: 'source.txt', content: 'blocked' }, unknown: true };
  const ticket = await bridge.invoke('prepare_file_action', { operation, parameters });
  const edit = () => bridge.invoke(operation, { ...parameters, fileTicket: ticket });
  await assert.rejects(edit(), /未知字段/);
  await assert.rejects(edit(), /凭据/);
  assert.equal(fs.readFileSync(path.join(workspace, 'source.txt'), 'utf8'), 'before');
});

test('原生桥拒绝junction和硬链接，不读取外部内容', async () => {
  const row = await fixture(true);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'private');
  fs.symlinkSync(outside, path.join(row.workspace, 'linked'), 'junction');
  await assert.rejects(row.invoke('capture_task_snapshot', { paths: ['linked/private.txt'] }), /链接|junction/);
  fs.linkSync(path.join(row.workspace, 'source.txt'), path.join(row.workspace, 'alias.txt'));
  await assert.rejects(row.capture(), /链接/);
  assert.equal(fs.readFileSync(path.join(outside, 'private.txt'), 'utf8'), 'private');
});

test('原生桥保留100路径和8MiB读取上限，错误不伪装missing', async () => {
  const row = await fixture(true);
  await assert.rejects(row.invoke('capture_task_snapshot', { paths: Array(101).fill('source.txt') }), /100/);
  await assert.rejects(row.invoke('capture_task_snapshot', { paths: ['source.txt', 'source.txt'] }), /重复/);
  fs.writeFileSync(path.join(row.workspace, 'large.bin'), Buffer.alloc(8 * 1024 * 1024 + 1));
  await assert.rejects(row.invoke('capture_task_snapshot', { paths: ['large.bin'] }), /8 MiB/);
});

test('没有原生宿主时显式失败，不降级不等价的JS快照或编辑', async () => {
  const row = await fixture(true);
  const executable = process.env.CODEGHOST_NATIVE_EXE;
  delete process.env.CODEGHOST_NATIVE_EXE;
  try { await assert.rejects(row.capture(), /CODEGHOST_NATIVE_EXE/); }
  finally { process.env.CODEGHOST_NATIVE_EXE = executable; }
  assert.equal(fs.readFileSync(path.join(row.workspace, 'source.txt'), 'utf8'), 'before');
});

test('新安全入口仍保留原生操作白名单和请求体积硬上限', () => {
  assert.throws(() => startNativeOperation(root, {}, 'unknown'), /未支持/);
  assert.throws(() => startNativeOperation(root, { content: 'a'.repeat(48 * 1024 * 1024) },
    'task-safety'), /48MiB/);
});

test('只有同一宿主的版本可复用，其他进程、文件变化均失效', async t => {
  const { workspace, bridge, invoke } = await fixture(true);
  const other = installNodeRuntime(workspace, false);
  t.after(() => { other.close(); bridge.close(); });
  const current = () => invoke('workspace_code_version', {});
  const first = await current();
  const request = { cmd: process.execPath, args: ['--version'], workspacePath: workspace,
    executionMode: 'autoedit', trackWorkspaceChanges: true };
  const { ticket } = await invoke('prepare_command', { request });
  const result = await invoke('exec_command', { ...request, commandTicket: ticket });
  assert.equal(result.exit_code, 0);
  const during = result.workspace_changes.code_version;
  const after = await current();
  for (const field of ['runtimeId','fingerprint','mutationRevision','environmentFingerprint']) {
    assert.match(first[field], /^[0-9a-f]{64}$/);
    assert.equal(first[field], during[field]);
    assert.equal(first[field], after[field]);
  }
  assert.equal((await invoke('exec_command', { ...request, commandTicket: ticket })).not_started, true);
  const isolated = await other.invoke('workspace_code_version', { workspacePath: workspace });
  assert.equal(isolated.fingerprint, after.fingerprint);
  assert.notEqual(isolated.runtimeId, after.runtimeId);
  await assert.rejects(other.invoke('prepare_command', { request }), /allow-write/);
  fs.writeFileSync(path.join(workspace, 'source.txt'), 'updated');
  let changed;
  for (let i=0;i<40;i++) {
    await new Promise(resolve => setTimeout(resolve, 25));
    changed = await current().catch(() => undefined);
    if (changed && changed.fingerprint !== after.fingerprint) break;
  }
  assert.ok(changed);
  assert.notEqual(changed.fingerprint, after.fingerprint);
  assert.notEqual(changed.mutationRevision, after.mutationRevision);
});

test('取消核对只影响目标命令，后续核对可用', async t => {
  const { workspace, bridge, invoke } = await fixture(true);
  t.after(() => bridge.close());
  const request = { cmd: process.execPath, args: ['-e','setTimeout(()=>{},20000)'], workspacePath: workspace,
    executionMode: 'autoedit', trackWorkspaceChanges: true };
  const { ticket } = await invoke('prepare_command', { request });
  const pending = invoke('exec_command', { ...request, commandTicket: ticket, commandId:'cancel-check' });
  await new Promise(resolve => setTimeout(resolve, 200));
  await invoke('cancel_command', { commandId:'cancel-check' });
  assert.equal((await pending).cancelled, true);
  assert.match((await invoke('workspace_code_version', {})).runtimeId, /^[0-9a-f]{64}$/);
});
