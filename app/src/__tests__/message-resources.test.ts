import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retainMessageAttachments, restoreMessageAttachment, configureMessageResourceReader } from '../api/messageResources';
import type { AttachmentData } from '../api/attachments';

const image: AttachmentData = { name: '合成图片.png', path: 'clipboard://fixture.png', kind: 'image', mime: 'image/png', size: 3, content: 'AQID' };
function nativeDisk(hook?: (args: { key: string; expected: string | null; value: string | null }) => void) {
  const disk = new Map<string, string>();
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: { key: string; expected: string | null; value: string | null }) => {
    if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
    assert.equal(command, 'persistent_kv_compare_exchange'); hook?.(args);
    if ((disk.get(args.key) ?? null) !== args.expected) return { swapped: false };
    if (args.value === null) disk.delete(args.key); else disk.set(args.key, args.value);
    return { swapped: true };
  } } } });
  return disk;
}

test('图文原资源分块保存，历史只保留元数据；中文、换行及跨块代理对原样恢复', async () => {
  const disk = nativeDisk();
  const content = '中文🙂\n\\"'.repeat(24000);
  const text: AttachmentData = { name: '测试.ts', path: 'clipboard://code', kind: 'text', mime: 'text/plain', content, size: new TextEncoder().encode(content).length };
  const saved = await retainMessageAttachments([image, text]);
  assert.equal(saved.length, 2); assert.ok(saved.every(item => item.resourceId && !('content' in item) && !('path' in item)));
  assert.deepEqual(await restoreMessageAttachment(saved[0]), image);
  assert.deepEqual(await restoreMessageAttachment(saved[1]), text);
  assert.ok(disk.size > 4);
  for (const value of disk.values()) assert.ok(JSON.stringify({ value }).length < 524288, '包含双重转义的IDE帧仍有余量');
  const reads: string[] = [];
  const dispose = configureMessageResourceReader(async key => { reads.push(key); return disk.get(key) ?? null; });
  assert.deepEqual(await restoreMessageAttachment(saved[0]), image); dispose();
  assert.equal(reads.length, 2, '插件按需只读目标资源的清单和分块');
});

test('缺块、篡改、错误身份、非法清单明确拒绝，不读取任意文件路径', async () => {
  const disk = nativeDisk(), [saved] = await retainMessageAttachments([image]);
  const key = 'codeghost.message-resource.' + saved.resourceId;
  const chunk = disk.get(key + '.0')!, manifest = disk.get(key)!;
  disk.delete(key + '.0'); await assert.rejects(restoreMessageAttachment(saved), /分块缺失/);
  disk.set(key + '.0', JSON.stringify('已篡改')); await assert.rejects(restoreMessageAttachment(saved), /校验失败/);
  disk.set(key + '.0', chunk); await assert.rejects(restoreMessageAttachment({ ...saved, name: 'other.png' }), /不符/);
  for (const raw of ['null', '{}', JSON.stringify({ version: 1, chars: 0, hashes: [] }), JSON.stringify({ version: 1, chars: 3, hashes: ['invalid'] })]) {
    disk.set(key, raw); await assert.rejects(restoreMessageAttachment(saved), /清单无效/);
  }
  disk.set(key, manifest);
  await assert.rejects(restoreMessageAttachment({ ...saved, resourceId: '../outside' }), /身份无效/);
  await assert.rejects(restoreMessageAttachment({ ...saved, resourceId: '-'.repeat(36) }), /身份无效/);
  await assert.rejects(restoreMessageAttachment({ ...saved, resourceId: undefined }), /旧记录/);
  disk.delete(key); await assert.rejects(restoreMessageAttachment(saved), /不存在/);
});

test('存储失败和取消回收本批资源，不提交半条消息；身份冲突不覆盖其他资源', async () => {
  let writes = 0;
  const disk = nativeDisk(args => { if (args.value !== null && ++writes === 3) throw new Error('合成磁盘失败'); });
  await assert.rejects(retainMessageAttachments([image, image]), /磁盘失败/); assert.equal(disk.size, 0);
  const controller = new AbortController();
  const cancelled = nativeDisk(args => { if (args.value !== null) controller.abort(); });
  await assert.rejects(retainMessageAttachments([image], controller.signal), { name: 'AbortError' }); assert.equal(cancelled.size, 0);
  const untouched = nativeDisk(args => { if (args.value !== null) untouched.set(args.key, '已有资源'); });
  await assert.rejects(retainMessageAttachments([image]), /身份冲突/); assert.deepEqual([...untouched.values()], ['已有资源']);
});

test('20个附件边界与无原生环境的开发预览往返', async () => {
  Object.assign(globalThis, { window: {} });
  const saved = await retainMessageAttachments(Array.from({ length: 20 }, () => image)); assert.equal(saved.length, 20);
  assert.deepEqual(await restoreMessageAttachment(saved[19]), image);
  await assert.rejects(retainMessageAttachments(Array.from({ length: 21 }, () => image)), /20个/);
  assert.deepEqual(await retainMessageAttachments([]), []);
});

test('异常大序列化及回收失败保持真实失败，不把半成品当作历史资源', async context => {
  const warned = context.mock.method(console, 'warn', () => {});
  let writes = 0;
  nativeDisk(args => { if (args.value === null) throw new Error('合成回收失败'); if (++writes === 2) throw new Error('合成保存失败'); });
  await assert.rejects(retainMessageAttachments([image]), /合成保存失败/); assert.equal(warned.mock.calls.length, 1);
  Object.assign(globalThis, { window: {} });
  await assert.rejects(retainMessageAttachments([{ ...textResource(), content: 'x'.repeat(60 * 1024 * 1024 + 1) }]), /保存上限/);
});

function textResource(): AttachmentData { return { name: 'fixture.txt', kind: 'text', mime: 'text/plain', path: 'clipboard://text', size: 1, content: 'x' }; }
