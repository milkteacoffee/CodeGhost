import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { successfulReadTargets } from '../api/readRecovery';
import { createCommandFailureGuard } from '../api/progressGuard';
import { readAgentFile } from '../api/agentFileRead';
import { readFilesTool } from '../api/batchFileRead';
import type { TextFileIdentity } from '../api/fs';

const workspace = 'D:/fixture';
const path = 'src/中文.txt';
const file = { name: 'read_file', arguments: { path } };
const command = { name: 'exec_command', arguments: { cmd: 'cat', args: [path] } };
const failed = { success: false, error: 'command unavailable', result: { success: false, exit_code: 1 } };
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const targets = ['d:/fixture/' + path];
function receipt(text: string, encoding = 'UTF-8', bytes = Buffer.from(text), bomBytes = 0) {
  const rawSha256 = hash(bytes);
  const identity: TextFileIdentity = { encoding, bomBytes, rawSha256, sourceBytes: bytes.length, guessed: false, roundtrip: true };
  const readSha256 = hash([rawSha256, encoding, bomBytes, bytes.length, text].join('\n'));
  return { path, text, text_identity: encoding === 'UTF-8' ? identity : { ...identity, readSha256 } };
}

test('按完整原文核对 UTF-8、文件头、中文、换行与空文件', () => {
  for (const text of ['', '中文🙂\r\n', '\ufeff中文\n末行']) {
    const body = receipt(text, 'UTF-8', Buffer.from(text), text.startsWith('\ufeff') ? 3 : 0);
    assert.deepEqual(successfulReadTargets(file, { success: true, result: body }, workspace), targets);
    for (const changed of [{ ...body, text: text + 'x' }, { ...body, path: 'other' },
      { ...body, text_identity: { ...body.text_identity, rawSha256: 'b'.repeat(64) } },
      { ...body, text_identity: { ...body.text_identity, sourceBytes: 123 } },
      { ...body, next_read: null, truncated: false }, { ...body, byte_offset: 0 }]) {
      assert.deepEqual(successfulReadTargets(file, { success: true, result: changed }, workspace), []);
    }
  }
});

test('转码回执同时绑定源字节和解码正文，拒绝猜测编码、错配与无法往返的结果', () => {
  for (const body of [receipt('中文\r\n', 'UTF-16LE', Buffer.from('\ufeff中文\r\n', 'utf16le'), 2),
    receipt('中文', 'GBK', Buffer.from('d6d0cec4', 'hex'))]) {
    const call = { ...file, arguments: { path, encoding: body.text_identity.encoding } };
    const matches = (value: unknown) => successfulReadTargets(call, { success: true, result: value }, workspace);
    assert.deepEqual(matches(body), targets);
    assert.deepEqual(matches({ ...body, text: body.text.slice(1) }), []);
    for (const patch of [{ guessed: true }, { roundtrip: false }, { readSha256: undefined },
      { rawSha256: '1'.repeat(64) }, { encoding: 'UTF-16BE' }, { sourceBytes: 16 }]) {
      assert.deepEqual(matches({ ...body, text_identity: { ...body.text_identity, ...patch } }), []);
    }
  }
});

test('缓存命中、局部请求、批量错位和终止状态不解除读取失败', () => {
  const guard = createCommandFailureGuard([], workspace);
  guard.observe(command, failed);
  const cache = { hit: true, reference: 'read-1' };
  guard.observe(file, { success: true, result: 'cached', cache });
  guard.observe(file, { success: true, result: receipt('cached'), cache });
  guard.observe({ ...file, arguments: { path, byte_offset: 8 } }, { success: true, result: 'tail' });
  guard.observe(file, { success: true, result: 'incomplete', outcomeUnknown: true });
  guard.observe({ name: 'read_files', arguments: { files: [{ path: 'other' }] } },
    { success: true, result: { files: [{ path, success: true, result: 'wrong' }] } });
  assert.equal(guard.incomplete(), true);
  guard.observe(file, { success: true, result: receipt('fresh') });
  assert.equal(guard.incomplete(), false);
  guard.observe(command, { ...failed, error: 'permission denied' });
  guard.observe(file, { success: true, result: receipt('fresh') });
  assert.equal(guard.incomplete(), true);
});

test('从历史记录恢复的拒绝、未审批和验证命令不能被普通文件读取清除', () => {
  for (const flags of [{ blocked: true }, { approvalPending: true as const }, { verification: true as const }]) {
    const guard = createCommandFailureGuard([['old', { cmd: 'cat', readTarget: targets[0], exitCode: 1,
      blocked: false, ...flags }]], workspace);
    guard.observe(file, { success: true, result: receipt('fresh') });
    assert.equal(guard.incomplete(), true);
  }
});

test('同命令重试退出为零仍要检查截断与缓存标记', () => {
  const guard = createCommandFailureGuard([], workspace);
  guard.observe(command, failed);
  const result = { success: true, exit_code: 0, stdout: 'text' };
  guard.observe(command, { success: true, result: { ...result, output_truncated: true } });
  assert.equal(guard.incomplete(), true);
  guard.observe(command, { success: true, result, cache: { hit: true, reference: 'old' } });
  assert.equal(guard.incomplete(), true);
  guard.observe(command, { success: true, result });
  assert.equal(guard.incomplete(), false);
});

test('真实读工具按请求顺序核对每项，批量部分失败不丢失已完整读取的记录', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const body = receipt('文本\r\nsecond');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: {
    invoke: async (name: string, args: { path: string }) => {
      assert.equal(name, 'read_file');
      return args.path === path ? { success: true, data: body.text, text_identity: body.text_identity }
        : { success: false, error: 'permission denied' };
    },
  } } });
  try {
    const context = { workspacePath: workspace };
    const page = await readAgentFile({ path, start_line: 2 }, context);
    assert.deepEqual(successfulReadTargets(file, { success: true, result: page }, workspace), []);
    const args = { files: [{ path: 'other' }, { path }] };
    const response = await readFilesTool(args, context);
    assert.equal(response.success, false);
    assert.deepEqual(successfulReadTargets({ name: 'read_files', arguments: args }, response, workspace), targets);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'window', saved);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
