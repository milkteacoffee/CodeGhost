import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const disk = new Map<string, string>();
const browser = new Map<string, string>();
let failRead = false, failWrite = false, conflict = false;
let beforeCas: (() => void) | undefined;
const normal = createPersistentKvFixture(async command => { throw new Error('Unexpected native command: ' + command); }, disk);
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (failRead && command === 'persistent_kv_get') { throw new Error('synthetic read failure'); }
  if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
    beforeCas?.(); beforeCas = undefined;
    if (failWrite) { throw new Error('synthetic write failure'); }
    if (conflict) { return { swapped: false, currentValue: disk.get(String(args?.key)) ?? null }; }
  }
  return normal(command, args);
};
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => browser.get(key) ?? null,
    setItem: (key: string, value: string) => browser.set(key, value), removeItem: (key: string) => browser.delete(key) },
  window: { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
const memory = await import('../api/dailyMemory');
const kv = await import('../api/persistentKv');
const { projectMemoryWorkspaceKey } = await import('../api/projectMemory');
const workspace = 'D:/fixture/memory';
const now = new Date(2026, 10, 6, 12, 0, 0);
const input = { id: 'session-a:turn-1', sessionId: 'session-a', workspacePath: workspace,
  request: '修复 src/auth.ts 登录流程', outcome: '验证失败，不能视为完成', now };
const prime = async (key: string, raw: string | null) => {
  if (raw === null) { disk.delete(key); } else { disk.set(key, raw); }
  await kv.readPersistentItem(key);
};
const reset = async () => {
  failRead = false; failWrite = false; conflict = false; beforeCas = undefined;
  await prime(memory.DAILY_MEMORY_KEY, '[]'); await prime(memory.DAILY_MEMORY_PREF_KEY, null);
};

await test('本机日期跨午夜与跨年，默认启用；关闭后不再记录', async () => {
  await reset(); assert.equal(memory.dailyMemoryEnabled(), true);
  assert.equal(memory.localMemoryDay(now), '2026-11-06');
  assert.equal(memory.localMemoryDay(new Date(2027, 0, 1, 0, 0)), '2027-01-01');
  assert.match(memory.localMemoryDay(), /^\d{4}-\d{2}-\d{2}$/);
  await memory.setDailyMemoryEnabled(false); assert.equal(memory.dailyMemoryEnabled(), false);
  await memory.captureDailyMemory(input); assert.deepEqual(await memory.readDailyMemories(workspace), []);
  await memory.setDailyMemoryEnabled(true); assert.equal(memory.dailyMemoryEnabled(), true);
  await memory.captureDailyMemory({ ...input, workspacePath: '' });
  await memory.captureDailyMemory({ ...input, request: ' ' });
  assert.deepEqual(memory.listDailyMemories(workspace), []);
});

await test('保存与重读、目录规范化、来源更新、隔离和真实失败状态', async () => {
  await reset(); await memory.captureDailyMemory(input);
  let entries = await memory.readDailyMemories('d:\\fixture\\memory\\');
  assert.equal(entries.length, 1); assert.match(entries[0].text, /验证失败/);
  assert.match(entries[0].text, /用户：修复/); assert.ok(!JSON.stringify(entries).includes(workspace));
  assert.deepEqual(await memory.readDailyMemories('D:/fixture/other'), []);
  await memory.captureDailyMemory({ ...input, outcome: '等待核验', records: ['验证 npm test：failed'] });
  entries = await memory.readDailyMemories(workspace);
  assert.equal(entries.length, 1); assert.match(entries[0].text, /等待核验/); assert.match(entries[0].text, /npm test/);
  assert.equal(entries[0].workspace, projectMemoryWorkspaceKey(workspace));
});

await test('长输入首尾摘录、脱敏和硬字符上限', async () => {
  await reset(); await memory.captureDailyMemory({ ...input, request: 'HEAD' + '中'.repeat(5000) + 'TAIL',
    outcome: '失败'.repeat(500), records: ['password=synthetic-secret-value', 'a'.repeat(5000) + 'END'] });
  const entry = (await memory.readDailyMemories(workspace))[0];
  assert.ok(entry.text.length <= memory.DAILY_MEMORY_CHARS);
  assert.match(entry.text, /HEAD/); assert.match(entry.text, /TAIL/); assert.match(entry.text, /END/);
  assert.match(entry.text, /中间内容省略/); assert.ok(!entry.text.includes('synthetic-secret-value'));
  await assert.rejects(memory.captureDailyMemory({ ...input, id: 'x'.repeat(241) }), /超长/);
  await assert.rejects(memory.captureDailyMemory({ ...input, sessionId: 'x'.repeat(121) }), /超长/);
});

await test('七日与全机容量边界，不动其他目录或原会话', async () => {
  await reset(); await memory.captureDailyMemory({ ...input, id: 'expired', now: new Date(2026, 9, 29) });
  await memory.captureDailyMemory({ ...input, id: 'seven-days', now: new Date(2026, 9, 31) });
  await memory.captureDailyMemory(input);
  assert.deepEqual((await memory.readDailyMemories(workspace)).map(entry => entry.id), ['seven-days', input.id]);
  const base = (await memory.readDailyMemories(workspace))[1];
  const full = Array.from({ length: memory.DAILY_MEMORY_LIMIT }, (_, index) => ({ ...base, id: 'cap-' + index }));
  await prime(memory.DAILY_MEMORY_KEY, JSON.stringify(full));
  await memory.captureDailyMemory({ ...input, id: 'newest', now: new Date(2026, 10, 6, 13) });
  const saved = await memory.readDailyMemories(workspace);
  assert.equal(saved.length, memory.DAILY_MEMORY_LIMIT); assert.ok(saved.some(entry => entry.id === 'newest'));
});

await test('并发不同条目均保留，删除有前像保护，写入冲突重试', async () => {
  await reset(); await Promise.all([memory.captureDailyMemory(input), memory.captureDailyMemory({ ...input, id: 'parallel' })]);
  const entries = await memory.readDailyMemories(workspace); assert.equal(entries.length, 2);
  const first = entries[0];
  await memory.captureDailyMemory({ ...input, id: first.id, outcome: '已修改记录' });
  await assert.rejects(memory.deleteDailyMemory(first), /已变化/);
  const latest = (await memory.readDailyMemories(workspace)).find(entry => entry.id === first.id)!;
  await memory.deleteDailyMemory(latest); await assert.rejects(memory.deleteDailyMemory(latest), /已变化/);
  assert.equal((await memory.readDailyMemories(workspace)).length, 1);
  conflict = true;
  await assert.rejects(memory.captureDailyMemory({ ...input, id: 'conflict' }), /持续更新/);
  await assert.rejects(memory.deleteDailyMemory((await memory.readDailyMemories(workspace))[0]), /持续更新/);
  await assert.rejects(memory.setDailyMemoryEnabled(false), /已变化/); conflict = false;
});

await test('并发关闭开关不会继续落库，原生读写错误保留原始数据', async () => {
  await reset(); await memory.captureDailyMemory(input);
  beforeCas = () => { disk.set(memory.DAILY_MEMORY_KEY, '[]'); disk.set(memory.DAILY_MEMORY_PREF_KEY, 'false'); };
  await memory.captureDailyMemory({ ...input, id: 'late' });
  assert.equal((await memory.readDailyMemories(workspace)).length, 0);
  await reset(); await memory.captureDailyMemory(input);
  const original = disk.get(memory.DAILY_MEMORY_KEY);
  failWrite = true; await assert.rejects(memory.captureDailyMemory(input), /write failure/);
  await assert.rejects(memory.deleteDailyMemory(memory.listDailyMemories(workspace)[0]), /write failure/);
  assert.equal(disk.get(memory.DAILY_MEMORY_KEY), original); failWrite = false;
  failRead = true; await assert.rejects(memory.captureDailyMemory(input), /read failure/); failRead = false;
});

await test('损坏、重复、超量及非法字段拒绝覆盖', async () => {
  await reset(); await memory.captureDailyMemory(input);
  const base = memory.listDailyMemories(workspace)[0];
  const invalid = ['{broken', '{}', JSON.stringify([null]), JSON.stringify([base, base]),
    JSON.stringify(Array.from({ length: 241 }, () => base)),
    ...[{ id: 1 }, { sessionId: null }, { workspace: 'wrong' }, { day: 'bad' }, { updatedAt: 'bad' },
      { text: ' ' }, { text: 'x'.repeat(1601) }, { id: 'x'.repeat(241) }, { sessionId: 'x'.repeat(121) }]
      .map(change => JSON.stringify([{ ...base, ...change }]))];
  for (const raw of invalid) {
    await prime(memory.DAILY_MEMORY_KEY, raw);
    await assert.rejects(memory.captureDailyMemory(input));
    await assert.rejects(memory.readDailyMemories(workspace));
    assert.throws(() => memory.listDailyMemories(workspace));
    assert.equal(disk.get(memory.DAILY_MEMORY_KEY), raw);
  }
});
