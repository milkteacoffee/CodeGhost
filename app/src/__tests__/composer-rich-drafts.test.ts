import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AttachmentData } from '../api/attachments';
import { COMPOSER_DRAFTS_KEY, readComposerDraft, restoreComposerInput, saveComposerDraft, saveComposerInput, type ComposerInputDraft } from '../api/composerDrafts';
import { flushPersistentKv, registerPersistentFlusher } from '../api/persistentKv';

const storage = new Map<string, string>();
let reject = (_key: string) => false;
beforeEach(() => {
  storage.clear(); reject = () => false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem(key: string, value: string) {
      if (reject(key)) throw new Error('disk full');
      storage.set(key, value);
    },
    removeItem: (key: string) => storage.delete(key),
  } });
});
const image = (content = 'YQ=='): AttachmentData => ({ kind: 'image', name: '截图.png', path: 'clipboard://1', content, size: 1, mime: 'image/png' });
const input = (attachments: AttachmentData[] = [image(), image('Yg==')]): ComposerInputDraft => ({
  text: '查看截图', attachments,
  references: [{ sessionId: 'one', messageId: 'm1', block: 'text', text: '保持原顺序', role: 'assistant', context: 'history' }],
});
const empty: ComposerInputDraft = { text: '', attachments: [], references: [] };
const resources = () => [...storage.keys()].filter(key => key.startsWith('codeghost.message-resource.draft.'));
const key = 'work:one';

test('重启后按原序恢复同名图文和引用，草稿索引不含原图，打字及排序不重写原件', async () => {
  const original = input();
  await saveComposerInput(key, original);
  const saved = readComposerDraft(key)!;
  assert.equal(resources().length, 2);
  assert.ok(!storage.get(COMPOSER_DRAFTS_KEY)!.includes('YQ=='));
  const restored = await restoreComposerInput(saved);
  assert.deepEqual(restored, original);
  const before = resources();
  const reversed = { ...restored, text: '重排', attachments: restored.attachments.slice().reverse() };
  const next = await saveComposerInput(key, reversed, saved.revision);
  assert.deepEqual(resources(), before);
  assert.deepEqual(await restoreComposerInput(next!), reversed);
  await assert.rejects(restoreComposerInput(saved), /其他窗口/);
  assert.throws(() => saveComposerDraft(key, '新输入', next!.revision), /图文草稿/);
});

test('纯图、纯引用也可恢复，移除或发送后仅清理本会话草稿原件', async () => {
  const original = { ...empty, attachments: [image()] };
  const other = 'code:two';
  storage.set('codeghost.message-resource.some-id.0', '历史原图');
  const first = await saveComposerInput(key, original);
  const second = await saveComposerInput(other, original);
  assert.equal(resources().length, 2);
  assert.deepEqual(await restoreComposerInput(first!), original);
  const ref = { ...empty, references: input().references };
  const updated = await saveComposerInput(key, ref, first!.revision);
  assert.deepEqual(await restoreComposerInput(updated!), ref);
  assert.equal(resources().length, 1);
  await saveComposerInput(key, empty, updated!.revision);
  assert.equal(readComposerDraft(key), undefined);
  assert.deepEqual(await restoreComposerInput(second!), original);
  await saveComposerInput(other, empty, second!.revision);
  assert.deepEqual(resources(), []);
  assert.equal(storage.get('codeghost.message-resource.some-id.0'), '历史原图');
});
test('资源缺失、跨会话劫持标识及分块损坏全部拒绝恢复', async () => {
  const saved = await saveComposerInput(key, input());
  const [part] = resources();
  const raw = storage.get(part)!;
  await assert.rejects(restoreComposerInput({ ...saved!, key: 'work:other' }), /缺失/);
  storage.set(part, raw.replace('YQ==', 'Yw=='));
  await assert.rejects(restoreComposerInput(saved!), /校验/);
  storage.delete(part);
  await assert.rejects(restoreComposerInput(saved!), /缺失/);
  assert.deepEqual(readComposerDraft(key), saved);
});
test('并发修改只提交一份原图并回收失败写入，不允许旧窗口清空新草稿', async () => {
  const results = await Promise.allSettled([saveComposerInput(key, input([image()])), saveComposerInput(key, input([image('Yg==')]))]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(resources().length, 1);
  await assert.rejects(saveComposerInput(key, empty, 'old'), /其他窗口/);
  assert.equal((await restoreComposerInput(readComposerDraft(key)!)).attachments.length, 1);
});
test('文字、引用或文本附件含认证信息时保护历史，磁盘写入失败回收本次已落盘分块', async () => {
  const old = saveComposerDraft(key, '旧草稿')!;
  const secret = 'api_key=' + 's'.repeat(24);
  await assert.rejects(saveComposerInput(key, { ...input(), text: secret }, old.revision), /认证/);
  await assert.rejects(saveComposerInput(key, { ...empty, references: [{ ...input().references[0], text: secret }] }, old.revision), /认证/);
  await assert.rejects(saveComposerInput(key, input([{ ...image(), kind: 'text', content: secret }]), old.revision), /安全/);
  reject = name => name.endsWith('.1');
  const large = { ...image(), content: 'YWFh'.repeat(300000), size: 900000 };
  await assert.rejects(saveComposerInput(key, input([large]), old.revision), /disk full/);
  assert.equal(resources().length, 0);
  assert.deepEqual(readComposerDraft(key), old);
});
test('退出刷新会等待异步保存，其他存储键不阻塞', async () => {
  let finished = false;
  const off = registerPersistentFlusher(async keys => {
    if (keys && !keys.includes(COMPOSER_DRAFTS_KEY)) return;
    await saveComposerInput(key, input());
    finished = true;
  });
  try {
    await flushPersistentKv(['codeghost.sessions']);
    assert.equal(finished, false);
    await flushPersistentKv();
    assert.equal(finished, true);
  } finally { off(); }
});
