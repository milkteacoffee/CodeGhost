import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureSessionStartup, parseStartupSessions, readSessionStartup, readStartupSnapshot,
  SESSION_STARTUP_MESSAGES } from '../api/sessionStartup';
import type { Session } from '../data/types';
import { AppProvider, useAppSnapshot } from '../store/store';
import { persistentGetItem, readLegacyPersistentItem, persistenceIssues, reportPersistenceIssue, resolvePersistenceIssue } from '../api/persistentKv';
import { SessionStartupNotice } from '../components/SessionStartupNotice';

const key = 'codeghost.sessions';
const storage = new Map<string, string>();
let denied = false;
let writes = 0;
Object.assign(globalThis, { localStorage: {
  getItem: (name: string) => { if (denied) { throw new Error('synthetic-private-value'); } return storage.get(name) ?? null; },
  setItem: (name: string, value: string) => { writes += 1; storage.set(name, value); },
  removeItem: (name: string) => { writes += 1; storage.delete(name); },
} });
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '',
  chips: [], files: [], messages: [{ t: 'user', text: '合成消息' }], ...patch,
});
const parse = (value: unknown) => captureSessionStartup(() => parseStartupSessions(JSON.stringify(value)));
const ready = <Value,>(result: ReturnType<typeof captureSessionStartup<Value>>) => {
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') { throw new Error('测试夹具恢复失败'); }
  return result.value;
};
function Probe() {
  const state = useAppSnapshot()();
  return createElement('output', { 'data-session': state.sessionId, 'data-workspace': state.workspacePath },
    state.sessions.work.map(item => `${item.id}:${item.status}:${item.messages.length}`).join('|'));
}
const render = () => renderToStaticMarkup(createElement(AppProvider, null, createElement(Probe)));

test('不存在的记录与已保存空列表可区分，正常及旧code历史完整保留', () => {
  assert.equal(parseStartupSessions(null), null);
  assert.deepEqual(ready(parse({ work: [] })), { work: [], code: [] });
  const history = { work: [session('work')], code: [session('legacy')] };
  assert.deepEqual(ready(parse(history)), history);
  assert.deepEqual(ready(parse({ code: [] })), { work: [], code: [] });
  const legacy = session('missing-arrays');
  delete (legacy as Partial<Session>).messages;
  delete (legacy as Partial<Session>).chips;
  delete (legacy as Partial<Session>).files;
  assert.equal(ready(parse({ work: [legacy] }))!.work.length, 1);
});

test('坏JSON、标量、未知根格式、空键和重复会话全部明确失败而非空历史', () => {
  for (const raw of ['', '{bad-private-payload', 'null', '0', '[]', 'true', '"text"']) {
    assert.deepEqual(captureSessionStartup(() => parseStartupSessions(raw)), { status: 'failed', reason: 'corrupt' });
  }
  for (const value of [{}, { future: [] }, { work: [], future: [] }, { work: null }, { work: {} },
    { work: [session('same'), session('same')] }, { code: [null] }]) {
    assert.deepEqual(parse(value), { status: 'failed', reason: 'corrupt' });
  }
});

test('单条损坏消息或核心字段不会丢弃另一条正确会话', () => {
  const patches: unknown[] = [null, 'invalid', { id: '' }, ...[
    { title: null }, { model: 1 }, { time: null }, { meta: [] }, { status: 'future' }, { badge: ['one'] },
    { badge: [1, 2] }, { messages: {} }, { messages: [null] }, { messages: [{ t: 'future' }] },
    { messages: [{ t: 'text', text: {} }] }, { messages: [{ t: 'text', id: 3 }] },
    { messages: [{ t: 'text', thinking: null }] }, { messages: [{ t: 'steps', steps: [null] }] },
    { messages: [{ t: 'tools', rows: {} }] }, { messages: [{ t: 'plan', plan: null }] },
    { messages: [{ t: 'plan', plan: {} }] }, { messages: [{ t: 'plan', plan: { steps: [null] } }] },
    { messages: [{ t: 'plan', plan: { steps: [], attempts: [null] } }] },
    { files: [null] }, { chips: [null] }, { chips: null },
  ].map(patch => ({ ...session('bad'), ...patch }))];
  for (const bad of patches) {
    const value = { work: [session('good'), bad] };
    const before = JSON.stringify(value);
    assert.deepEqual(parse(value), { status: 'failed', reason: 'corrupt' });
    assert.equal(JSON.stringify(value), before);
  }
  assert.equal(parse({ work: [session('rich', { messages: [{ t: 'plan', plan: {
    summary: '合成计划', status: 'done', steps: [], attempts: [],
  } }] })] }).status, 'ready');
});

test('同步读错误只返回安全结果，不泄露原文', () => {
  const result = captureSessionStartup(() => { throw new Error('synthetic-secret-payload'); });
  assert.deepEqual(result, { status: 'failed', reason: 'read' });
  assert.ok(!JSON.stringify(result).includes('synthetic-secret-payload'));
});

test('异步成功、同步抛错、读取拒绝和损坏格式均收束，已完成请求不触发超时', async () => {
  assert.deepEqual(await readSessionStartup(async () => 7), { status: 'ready', value: 7 });
  assert.deepEqual(await readSessionStartup(() => { throw new Error('private'); }, 10), { status: 'failed', reason: 'read' });
  assert.deepEqual(await readSessionStartup(async () => { throw new Error('private'); }, 10), { status: 'failed', reason: 'read' });
  assert.deepEqual(await readSessionStartup(async () => parseStartupSessions('bad'), 10), { status: 'failed', reason: 'corrupt' });
});

test('原生读取超时后允许新一次重试，旧结果迟到或拒绝不更改新结果', async () => {
  let finish: (value: string) => void = () => undefined;
  const old = readSessionStartup(() => new Promise<string>(resolve => { finish = resolve; }), 5);
  assert.deepEqual(await old, { status: 'failed', reason: 'timeout' });
  const retried = await readSessionStartup(async () => 'new', 20);
  finish('stale');
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.deepEqual(await old, { status: 'failed', reason: 'timeout' });
  assert.deepEqual(retried, { status: 'ready', value: 'new' });
  let rejectOld: (reason: Error) => void = () => undefined;
  const rejected = readSessionStartup(() => new Promise((_resolve, reject) => { rejectOld = reject; }), 5);
  assert.equal((await rejected).status, 'failed');
  rejectOld(new Error('late-private'));
  await new Promise(resolve => setTimeout(resolve, 1));
});

test('权威快照和迁移标记优先，只在未迁移时只读旧副本，不写任何存储', async () => {
  const disk = new Map([[key, '{"work":[]}'], ['codeghost.kv-migrated.prefs.v1', 'removed']]);
  const fallbacks: string[] = [];
  const snapshot = await readStartupSnapshot({ read: async name => disk.get(name) ?? null,
    fallback: name => { fallbacks.push(name); return '[]'; } });
  assert.deepEqual(snapshot, { sessions: '{"work":[]}', prefs: null, processRegistry: '[]' });
  assert.deepEqual(fallbacks, ['codeghost.process-registry.v1']);
  assert.equal(disk.size, 2);
  assert.deepEqual(await readSessionStartup(() => readStartupSnapshot({ read: async () => 3, fallback: () => null })),
    { status: 'failed', reason: 'corrupt' });
  assert.deepEqual(await readSessionStartup(() => readStartupSnapshot({ read: async () => { throw new Error('private'); }, fallback: () => null })),
    { status: 'failed', reason: 'read' });
});

test('SSR启动缺失记录/完整历史/旧模式合并，保留空草稿且不在读取中写回', () => {
  storage.clear(); writes = 0;
  assert.match(render(), /data-session=""/);
  storage.set(key, JSON.stringify({ work: [session('history', { status: 'run' })], code: [session('legacy')] }));
  const before = storage.get(key);
  const html = render();
  assert.match(html, /data-session="" data-workspace=""/);
  assert.match(html, /history:err:2\|legacy:done:1/);
  assert.equal(storage.get(key), before);
  assert.equal(writes, 0);
});

test('复现回归：一条null消息使工作台整体受保护，原记录逐字保留且能重新读取', () => {
  const raw = JSON.stringify({ work: [session('good'), session('bad', { messages: [null] as never })] });
  storage.set(key, raw); writes = 0;
  const html = render();
  assert.match(html, /暂未打开工作台/);
  assert.match(html, /重试读取/);
  assert.ok(!html.includes('<output'));
  assert.equal(storage.get(key), raw);
  assert.equal(writes, 0);
  storage.set(key, JSON.stringify({ work: [session('good')] }));
  assert.match(render(), /good:done:1/);
});

test('JSON损坏和访问被拒绝都阻断启动，严格只读访问不吞错或迁移', () => {
  storage.set(key, '{invalid-private'); writes = 0;
  assert.equal(persistentGetItem(key), '{invalid-private');
  assert.equal(readLegacyPersistentItem(key), '{invalid-private');
  assert.match(render(), /历史会话格式损坏/);
  assert.equal(storage.get(key), '{invalid-private');
  assert.equal(writes, 0);
  assert.throws(() => readLegacyPersistentItem('untrusted'), /无效/);
  denied = true;
  try {
    const html = render();
    assert.match(html, /暂时无法读取/);
    assert.ok(!html.includes('synthetic-private-value'));
    assert.ok(!html.includes('<output'));
  } finally { denied = false; }
});

test('启动保护界面品牌、加载、所有失败原因和重试可访问语义完整', () => {
  const loading = renderToStaticMarkup(createElement(SessionStartupNotice, { retry: () => undefined }));
  assert.match(loading, /icon-codeghost.svg/);
  assert.match(loading, /role="status"/);
  assert.ok(!loading.includes('<button'));
  for (const reason of ['corrupt', 'read', 'timeout'] as const) {
    const html = renderToStaticMarkup(createElement(SessionStartupNotice, { reason, retry: () => undefined }));
    assert.match(html, /role="alert"/);
    assert.ok(html.includes(SESSION_STARTUP_MESSAGES[reason]));
    assert.match(html, /重试读取/);
  }
});

test('恢复成功只清除同一启动告警，不吞掉新的写入故障', () => {
  reportPersistenceIssue(key, SESSION_STARTUP_MESSAGES.read);
  resolvePersistenceIssue(key, SESSION_STARTUP_MESSAGES.read);
  assert.equal(persistenceIssues().some(issue => issue.key === key), false);
  reportPersistenceIssue(key, '合成写入故障');
  resolvePersistenceIssue(key, SESSION_STARTUP_MESSAGES.read);
  assert.equal(persistenceIssues().find(issue => issue.key === key)?.message, '合成写入故障');
  resolvePersistenceIssue(key, '合成写入故障');
});
