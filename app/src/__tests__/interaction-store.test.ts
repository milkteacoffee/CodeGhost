import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReducerStore, selectSnapshot } from '../store/reducerStore';
import { createPersistentKvFixture } from './persistent-kv-fixture';

test('独立存储按最新状态执行连续动作，忽略相同快照并正确退订', () => {
  const store = createReducerStore((state: number, action: 'toggle' | 'noop') => action === 'noop' ? state : 1 - state, 0);
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  store.dispatch('noop');
  assert.equal(notifications, 0);
  for (let index = 0; index < 101; index += 1) { store.dispatch('toggle'); }
  assert.equal(store.getSnapshot(), 1);
  assert.equal(notifications, 101);
  unsubscribe(); store.dispatch('toggle');
  assert.equal(store.getSnapshot(), 0);
  assert.equal(notifications, 101);
});

test('reducer 失败不改变状态、不发送成功通知', () => {
  const failure = new Error('合成保存失败');
  const store = createReducerStore((): number => { throw failure; }, 5);
  let notifications = 0;
  store.subscribe(() => { notifications += 1; });
  assert.throws(() => store.dispatch('write'), failure);
  assert.equal(store.getSnapshot(), 5);
  assert.equal(notifications, 0);
});

test('选中字段快照稳定，无关字段变化不会生成新的选择对象', () => {
  const messages = ['合成消息'];
  const store = createReducerStore((state: { open: boolean; messages: string[] }, action: Partial<typeof state>) =>
    ({ ...state, ...action }), { open: false, messages });
  let selections = 0;
  const snapshot = selectSnapshot(store.getSnapshot, state => { selections += 1; return { messages: state.messages }; },
    (previous, next) => previous.messages === next.messages);
  const original = snapshot();
  assert.equal(snapshot(), original);
  assert.equal(selections, 1);
  store.dispatch({ open: true });
  assert.equal(snapshot(), original);
  assert.equal(selections, 2);
  store.dispatch({ messages: ['新消息'] });
  assert.notEqual(snapshot(), original);
  assert.deepEqual(snapshot(), { messages: ['新消息'] });
  const direct = selectSnapshot(store.getSnapshot, state => state.messages);
  assert.equal(direct(), store.getSnapshot().messages);
});

test('共享应用 reducer 保持侧栏奇偶性、菜单互斥和原子偏好字段合并', async () => {
  const calls: string[] = [];
  const disk = new Map<string, string>([['codeghost.prefs.v1', JSON.stringify({ cliField: '保留' })]]);
  const invoke = createPersistentKvFixture(async command => { calls.push(command); return null; }, disk);
  Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } } } });
  const { initialState, reducer } = await import('../store/store');
  const { flushPersistentKv } = await import('../api/persistentKv');
  const store = createReducerStore(reducer, initialState);
  store.dispatch({ type: 'SET', payload: { sidebarCollapsed: true } });
  assert.equal(store.getSnapshot(), initialState);
  for (let index = 0; index < 101; index += 1) {
    store.dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'left' } });
  }
  assert.equal(store.getSnapshot().sidebarCollapsed, false);
  store.dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'right', exclusive: true } });
  assert.equal(store.getSnapshot().sidebarCollapsed, true);
  assert.equal(store.getSnapshot().reviewCollapsed, false);
  store.dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'right', exclusive: true } });
  store.dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'left', exclusive: true } });
  assert.equal(store.getSnapshot().reviewCollapsed, true);
  store.dispatch({ type: 'TOGGLE_COMPOSER_PANEL', payload: 'model' });
  assert.equal(store.getSnapshot().modelPanelOpen, true);
  store.dispatch({ type: 'TOGGLE_COMPOSER_PANEL', payload: 'exec' });
  assert.equal(store.getSnapshot().modelPanelOpen, false);
  assert.equal(store.getSnapshot().execPanelOpen, true);
  store.dispatch({ type: 'TOGGLE_COMPOSER_PANEL', payload: 'exec' });
  assert.equal(store.getSnapshot().execPanelOpen, false);
  const unchanged = store.getSnapshot();
  store.dispatch({ type: 'SET', payload: {} });
  store.dispatch({ type: 'TOAST', payload: null });
  assert.equal(store.getSnapshot(), unchanged);
  store.dispatch({ type: 'TOAST', payload: '提示' });
  assert.equal(store.getSnapshot().toast, '提示');
  assert.equal(store.getSnapshot().sessions, initialState.sessions);
  await flushPersistentKv();
  const prefs = JSON.parse(disk.get('codeghost.prefs.v1')!);
  assert.equal(prefs.cliField, '保留');
  assert.equal(prefs.sidebarCollapsed, false);
  assert.equal(prefs.reviewCollapsed, true);
  const session: import('../data/types').Session = { id: 'stream-alpha', title: '流式夹具', model: 'fixture', time: '12:00', status: 'run', badge: ['run', '运行中'], meta: '', chips: [], files: [], messages: [] };
  const other = { ...session, id: 'stream-beta' };
  const streaming = createReducerStore(reducer, { ...initialState, sessions: { work: [session, other] } });
  let streamNotifications = 0;
  streaming.subscribe(() => { streamNotifications += 1; });
  const syntheticKey = 'sk-' + 'aB9'.repeat(14);
  streaming.dispatch({ type: 'SET_SESSION_STREAM_PATCH', payload: { mode: 'work', id: session.id, streamText: syntheticKey, streamThinking: syntheticKey } });
  const updated = streaming.getSnapshot().sessions.work[0];
  assert.equal(streamNotifications, 1);
  assert.equal(streaming.getSnapshot().sessions.work[1], other);
  assert.equal(updated.messages, session.messages);
  assert.ok(!updated.streamText?.includes(syntheticKey));
  assert.ok(!updated.streamThinking?.includes(syntheticKey));
  await flushPersistentKv();
  assert.deepEqual(calls, []);
});
