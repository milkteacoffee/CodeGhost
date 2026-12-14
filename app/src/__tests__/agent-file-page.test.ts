import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAgentFile } from '../api/agentFileRead';
import { parseBatchReadFiles, readFilesTool } from '../api/batchFileRead';
import { successfulReadTargets } from '../api/readRecovery';

const revision = 'a'.repeat(64), context = { workspacePath: 'D:/synthetic' };
const large = async () => { throw new Error('文件超过 2 MiB 读取上限，请使用内容搜索定位相关片段'); };

test('模型分页请求原生有界窗口，旧运行时仅允许准确UTF-8源字节续读', async () => {
  const text = '中'.repeat(11000), bytes = new TextEncoder().encode(text).length;
  const result: any = await readAgentFile({ path: 'bom.ts', byte_offset: 0 }, context, large, async request => {
    assert.equal(request.encoding, 'auto');
    assert.equal(request.maxCharacters,10000);
    assert.equal(request.maxLines,200);
    return { text: text.slice(0, 10000), offset: 0, end: 30003, next: 30003, totalBytes: bytes + 3, revision, encoding: 'UTF-8' };
  });
  assert.equal(result.next_read.byte_offset, 30003);
  for (const encoding of ['UTF-16LE', 'GBK', 'gb18030']) {
    await assert.rejects(readAgentFile({ path: 'legacy.txt', byte_offset: 0 }, context, large, async () => ({
      text: '合成', offset: 0, end: 4, next: null, totalBytes: 4, revision, encoding,
    })), /仅支持 UTF-8/);
  }
});

test('小文件保留行窗口，大文件整读失败后自动分页并保留准确字节续读', async () => {
  assert.equal(await readAgentFile({ path: 'small.ts' }, context, async () => 'original'), 'original');
  const text = '中' + '🙂'.repeat(6000);
  const first: any = await readAgentFile({ path: 'big.ts' }, context, large, async request => ({
    text, offset: request.offset, next: null, totalBytes: new TextEncoder().encode(text).length, revision,
  }));
  assert.equal(first.text.length, 9999);
  assert.equal(first.next_read.byte_offset, new TextEncoder().encode(first.text).length);
  assert.equal(first.next_read.revision, revision); assert.equal(first.truncated, true);
  const tail = '末尾🙂';
  const last: any = await readAgentFile(first.next_read, context, large, async request => ({
    text: tail, offset: request.offset, next: null, totalBytes: request.offset + new TextEncoder().encode(tail).length, revision,
  }));
  assert.equal(last.next_read, null); assert.equal(last.truncated, false);
  assert.deepEqual(successfulReadTargets({ name: 'read_file', arguments: { path: 'big.ts' } }, { success: true, result: first }, context.workspacePath), []);
});

test('字节页上限与行数有界，不混淆行列与字节，也不对权限失败静默换通道', async () => {
  const load = async () => ({ text: 'x\n'.repeat(400), offset: 0, next: null, totalBytes: 800, revision });
  const limited: any = await readAgentFile({ path: 'large', line_count: 5 }, context, large, load);
  assert.equal(limited.text, 'x\n'.repeat(5)); assert.equal(limited.next_read.byte_offset, 10);
  for (const args of [{ byte_offset: 1 }, { byte_offset: -1 }, { byte_offset: 0, start_line: 1 },
    { byte_offset: 0, revision: 'invalid' }, { start_line: 2 }, { start_column: 2 }, { line_count: 0 }]) {
    await assert.rejects(readAgentFile({ path: 'large', ...args }, context, large, load));
  }
  await assert.rejects(readAgentFile({ path: 'large', byte_offset: 0 }, {}, large, load), /授权工作区/);
  let fallback = 0;
  await assert.rejects(readAgentFile({ path: 'large' }, context, async () => { throw new Error('权限拒绝'); },
    async request => { fallback++; return { ...await load(), offset: request.offset }; }), /权限拒绝/);
  assert.equal(fallback, 0);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(readAgentFile({ path: 'large' }, { ...context, signal: abort.signal }, large, load), /abort/i);
});

test('批量字节页参数正常解析、无修订或混合范围在读取前失败，逐文件失败仍可见', async () => {
  assert.deepEqual(parseBatchReadFiles({ files: [{ path: 'big', byte_offset: 123, revision }] }), [{ path: 'big', byte_offset: 123, revision }]);
  for (const entry of [{ byte_offset: 1 }, { byte_offset: 0, start_column: 1 }, { revision }, { byte_offset: 0, revision: 'wrong' }]) {
    assert.throws(() => parseBatchReadFiles({ files: [{ path: 'big', ...entry }] }), /字节分页/);
  }
  const result = await readFilesTool({ files: [{ path: 'okay' }, { path: 'denied' }] }, context, async path => {
    if (path === 'denied') throw new Error('权限拒绝'); return 'small';
  });
  assert.equal(result.success, false); assert.equal(result.result.succeeded, 1); assert.equal(result.result.failed, 1);
});
