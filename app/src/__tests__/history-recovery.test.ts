import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHistorySnapshots } from '../api/historyRecovery';
import { storageFailure } from '../api/storageFailure';

const row = (id: string, text = 'base') => ({ id, title: text, messages: [{ t: 'user', text }] });
const raw = (work: ReturnType<typeof row>[], code?: ReturnType<typeof row>[]) => JSON.stringify({ work, ...(code ? { code } : {}), historyStore: { revision: 'a'.repeat(64) } });

test('三方比较合并不同会话、新增和删除，保留远程版本与两侧内容', () => {
  const base = raw([row('a'), row('b'), row('c')]);
  const result = mergeHistorySnapshots(base, raw([row('a', 'local'), row('b'), row('c'), row('d')]), raw([row('a'), row('b', 'remote')]))!;
  const value = JSON.parse(result);
  assert.deepEqual(value.work.map((r: { id: string }) => r.id), ['a', 'b', 'd']);
  assert.deepEqual(value.work.map((r: { title: string }) => r.title), ['local', 'remote', 'base']);
  assert.equal(value.historyStore.revision, 'a'.repeat(64));
  assert.ok(mergeHistorySnapshots(raw([], [row('code')]), raw([], []), raw([], [row('code')])));
});

test('同会话双写、删除对修改和损坏快照失败关闭，不选最后写入者', () => {
  const base = raw([row('a')]);
  assert.equal(mergeHistorySnapshots(base, raw([row('a', 'ours')]), raw([row('a', 'theirs')])), undefined);
  assert.equal(mergeHistorySnapshots(base, raw([]), raw([row('a', 'theirs')])), undefined);
  for (const invalid of ['broken', 'null', '[]', '{"work":{}}', '{"work":[null]}', raw([row('a'), row('a')]), '{"secret":"never"}']) {
    assert.equal(mergeHistorySnapshots(invalid, base, base), undefined);
  }
  assert.ok(mergeHistorySnapshots(base, raw([row('a', 'same')]), raw([row('a', 'same')])));
});

test('存储错误提供固定分类与恢复动作，不回显原始路径或正文', () => {
  for (const [message, code, retryable] of [
    ['STORAGE_CONFLICT', 'conflict', true], ['STORAGE_HISTORY_MERGE_CONFLICT', 'history_conflict', false],
    ['STORAGE_VALUE_TOO_LARGE', 'size', false], ['os error 112', 'disk_full', true],
    ['STORAGE_FILE_BUSY', 'busy', true], ['应用存储正在被其他进程更新，请重试', 'busy', true],
    ['STORAGE_REPLACE_DENIED', 'permission', true], ['历史引用已失效', 'history_invalid', false],
  ] as const) {
    const result = storageFailure(new Error(message + ' D:/private/fixture api_key=secret'))!;
    assert.equal(result.code, code); assert.equal(result.retryable, retryable);
    assert.ok(!result.message.includes('private') && !result.message.includes('secret'));
  }
  assert.equal(storageFailure(undefined), undefined);
  assert.equal(storageFailure('unknown'), undefined);
});
