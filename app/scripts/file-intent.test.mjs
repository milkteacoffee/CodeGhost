import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installNodeRuntime } from './node-command-bridge.mjs';
import { runPreparedFile } from './fixtures/prepared-file.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-file-intent-'));
  const runtime = installNodeRuntime(root, true);
  t.after(() => {
    runtime.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { invoke } = runtime;
  const parameters = { workspacePath: root, path: 'result.txt', content: '初始内容' };
  const prepare = (params = parameters) => invoke('prepare_file_action', { operation: 'write_file', parameters: params });
  const write = (fileTicket, overrides) => invoke('write_file', { ...parameters, ...overrides, fileTicket });
  return { root, runtime, invoke, prepare, write, parameters, file: path.join(root, parameters.path) };
}

test('文件授权只可使用一次，并发调用只有一次落盘', async t => {
  const { write, prepare, file } = fixture(t);
  await assert.rejects(write(undefined), /凭据/);
  const ticket = await prepare();
  const results = await Promise.allSettled([write(ticket), write(ticket)]);
  assert.equal(results.filter(x => x.status === 'fulfilled' && x.value.success).length, 1);
  assert.equal(results.filter(x => x.status === 'rejected' && /凭据/.test(x.reason.message)).length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), '初始内容');
});

test('改参、换操作、撤销、提前取消和跨实例调用不产生写入', async t => {
  const { root, write, invoke, parameters, prepare, file } = fixture(t);
  for (const changes of [{ content: '替换' }, { path: 'other.txt' }, { executionMode: 'autoedit' }]) {
    const ticket = await prepare();
    await assert.rejects(write(ticket, changes), /变化/);
    await assert.rejects(write(ticket), /凭据/);
  }
  await assert.rejects(invoke('delete_file', { ...parameters, fileTicket: await prepare() }), /变化/);
  const ticket = await prepare();
  await invoke('discard_file_action', { ticket });
  await assert.rejects(write(ticket), /凭据/);
  await invoke('cancel_command', { commandId: 'cancel-1' });
  await assert.rejects(write(await prepare(), { __codeghostOperationId: 'cancel-1' }), /取消/);
  const other = installNodeRuntime(root, true);
  t.after(() => other.close());
  await assert.rejects(other.invoke('write_file', { ...parameters, fileTicket: await prepare() }), /凭据/);
  await assert.rejects(prepare({ ...parameters, executionMode: 'plan' }), /只读/);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('准备后目标出现、文件替换和父目录替换均失效', async t => {
  const { root, prepare, write, parameters, file } = fixture(t);
  const first = await prepare();
  fs.writeFileSync(file, '用户文件');
  await assert.rejects(write(first), /变化/);
  const next = await prepare();
  fs.renameSync(file, file + '.backup');
  fs.writeFileSync(file, '外部内容');
  await assert.rejects(write(next), /变化/);
  assert.equal(fs.readFileSync(file, 'utf8'), '外部内容');
  const dir = path.join(root, 'sub');
  fs.mkdirSync(dir);
  const nested = { ...parameters, path: 'sub/new.txt' };
  const pending = await prepare(nested);
  fs.renameSync(dir, dir + '-old');
  fs.mkdirSync(dir);
  await assert.rejects(write(pending, nested), /变化/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('所选目录只允许空目录移除，普通写入、替换和删除逐次授权', async t => {
  const { root, invoke, file, parameters } = fixture(t);
  const run = (operation, args) => runPreparedFile(invoke, operation, { workspacePath: root, ...args });
  assert.ok((await run('create_dir', { path: 'sub' })).success);
  fs.writeFileSync(path.join(root, 'sub', 'keep.txt'), '用户内容');
  assert.equal((await run('remove_empty_dir', { path: 'sub' })).success, false);
  assert.equal(fs.readFileSync(path.join(root, 'sub', 'keep.txt'), 'utf8'), '用户内容');
  assert.ok((await run('delete_file', { path: 'sub/keep.txt' })).success);
  assert.ok((await run('remove_empty_dir', { path: 'sub' })).success);
  assert.ok((await run('write_file', parameters)).success);
  assert.ok((await run('replace_text', { path: parameters.path, oldText: '初始', newText: '更新' })).success);
  assert.equal(fs.readFileSync(file, 'utf8'), '更新内容');
  assert.ok((await run('delete_file', { path: parameters.path })).success);
  await assert.rejects(run('remove_empty_dir', { path: '.' }), /根目录/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('授权过期、运行环境关闭以及操作目录越界均拒绝', async t => {
  const { runtime, write, prepare, parameters, file } = fixture(t);
  const ticket = await prepare();
  const now = performance.now();
  t.mock.method(performance, 'now', () => now + 120001);
  await assert.rejects(write(ticket), /变化/);
  await assert.rejects(prepare({ ...parameters, path: '../outside' }), /越界/);
  const closed = await prepare();
  runtime.close();
  await assert.rejects(write(closed), /已关闭/);
  assert.equal(fs.existsSync(file), false);
});
