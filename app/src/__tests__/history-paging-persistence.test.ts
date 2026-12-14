import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { sessionTurnFixture } from './sessionTurnFixture';

const disk = new Map<string, string>();
const storage = new Map<string, string>();
const events: unknown[] = [];
let revision = '';
let block: Promise<void> | undefined;
let fail = false;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const invoke = async (command: string, args: Record<string, any> = {}): Promise<unknown> => {
  if (command === 'persistent_kv_list') return [];
  if (command === 'persistent_kv_migrate_secrets') return 0;
  if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
  if (command === 'persistent_kv_set') {
    if (args.key !== 'codeghost.sessions') { disk.set(args.key, args.value); return; }
    await block;
    if (fail) throw new Error('fixture disk unavailable');
    const saved = JSON.parse(args.value);
    if (revision) assert.equal(saved.historyStore.revision, revision, '发送队列携带本客户端已提交版本');
    disk.set(args.key, args.value);
    revision = hash(args.value);
    const archived = saved.work.map((session: any) => ({ id: session.id, workspacePath: session.workspacePath,
      items: session.messages.slice(0, 64).map((message: any, position: number) => ({ position,
        message: { t: message.t, id: message.id, usage: message.usage, historyRef: { sessionId: session.id, page: 'a'.repeat(64),
          index: position, position, digest: hash(JSON.stringify(message)) } } })) }));
    return { historyStore: { revision }, archived };
  }
  throw new Error('Unexpected fixture command: ' + command);
};
const target = Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
target.addEventListener('codeghost:history-saved', (event: Event) => events.push((event as CustomEvent).detail));
Object.assign(globalThis, { window: target, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const { hydratePersistentKv, persistentStorage, flushPersistentKv } = await import('../api/persistentKv');

test('原生成功回执释放KV缓存旧正文，不重复写盘；迟到回执不覆盖更新和未保存数据', async () => {
  await hydratePersistentKv();
  const session = { ...sessionTurnFixture(), id: 'paging-fixture', workspacePath: 'D:/fixture',
    messages: Array.from({ length: 65 }, (_, index) => ({ t: 'text', id: `m${index}`, text: `unique-body-${index}`,
      usage: { inputTokens: index, outputTokens: 1 } })) };
  const save = (value: typeof session) => persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [value] }));
  save(session);
  await flushPersistentKv();
  const cached = JSON.parse(persistentStorage.getItem('codeghost.sessions')!);
  assert.equal(cached.work[0].messages[0].text, undefined);
  assert.ok(cached.work[0].messages[0].historyRef);
  assert.equal(cached.work[0].messages[64].text, 'unique-body-64');
  assert.equal(cached.work[0].messages[4].usage.inputTokens, 4);
  assert.equal(events.length, 1);
  assert.ok(disk.get('codeghost.sessions')!.includes('unique-body-0'), '测试磁盘夹具保留原文，生产Rust另验证真实页文件');
  let release!: () => void;
  block = new Promise(resolve => { release = resolve; });
  const first = { ...session, title: 'first' };
  save(first);
  await new Promise(resolve => setTimeout(resolve, 0));
  const newer = { ...session, title: 'newer', messages: session.messages.map((message, index) => index === 64 ? { ...message, text: 'pending-new-content' } : message) };
  save(newer);
  release(); block = undefined;
  await flushPersistentKv();
  assert.equal(JSON.parse(disk.get('codeghost.sessions')!).work[0].title, 'newer');
  assert.equal(JSON.parse(persistentStorage.getItem('codeghost.sessions')!).work[0].messages[64].text, 'pending-new-content');
  assert.equal(events.length, 2, '过期回执不发布页面替换，仅发布最新成功提交');
  fail = true;
  save({ ...newer, title: 'unsaved' });
  await assert.rejects(flushPersistentKv(), /PERSISTENT_KV_UNSAVED/);
  assert.equal(JSON.parse(persistentStorage.getItem('codeghost.sessions')!).work[0].title, 'unsaved');
  assert.equal(events.length, 2, '写盘失败不能释放未保存正文');
});
