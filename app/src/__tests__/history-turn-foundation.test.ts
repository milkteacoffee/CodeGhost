import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { Message, Session } from '../data/types';
import { sessionTurnFixture } from './sessionTurnFixture';
import { conversationBlocks, conversationTurnRanges } from '../lib/conversationBlocks';
import { historyContinuation, pageSavedSession, HISTORY_VIEW_CHARACTER_LIMIT, HISTORY_VIEW_PAGE_LIMIT } from '../api/historyPaging';
import { createTurnHistoryView, type TurnHistoryOptions } from '../components/useTurnHistory';
import { mergeHistoryPage, type HistoryPageItem, type loadHistoryPage } from '../api/historyStore';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function fixture(messages: Message[], id = 'turn-foundation') {
  const session: Session = { ...sessionTurnFixture(), id, status: 'done', workspacePath: 'D:/fixture/history-turn', messages };
  const pages = new Map<string, HistoryPageItem[]>();
  const archived = { id, workspacePath: session.workspacePath, items: [] as Array<{ position: number; message: Message }> };
  for (let start = 0; start + 64 < messages.length; start += 64) {
    const page = hash('page:' + start);
    const items = messages.slice(start, start + 64).map((message, index) => ({ message, position: start + index, digest: hash(JSON.stringify(message)) }));
    pages.set(page, items);
    for (const [index, item] of items.entries()) archived.items.push({ position: item.position, message: {
      t: item.message.t, id: item.message.id, historyRef: { sessionId: id, page, index, position: item.position, digest: item.digest },
    } });
  }
  const paged: Session = { ...session, messages: messages.map((message, index) => archived.items.find(item => item.position === index)?.message ?? message) };
  return { session, paged, pages, archived };
}
const prefix = (): Message[] => Array.from({ length: 62 }, (_, index) => ({ t: index % 2 ? 'text' : 'user', id: 'p' + index, text: '旧轮' }));
const complete = (): Message[] => [{ t: 'user', id: 'goal', text: '当前需求' }, { t: 'activity', id: 'activity', activity: {
  runId: 1, startedAt: 1, updatedAt: 2, finishedAt: 2, ended: true, phase: 'done', detail: '', workspacePath: '',
  entries: [], omittedEntries: 0, failedTools: 0, blockedTools: 0,
} }, { t: 'tools', text: '工具' }, { t: 'user', text: '补充要求' }, { t: 'text', id: 'result', text: '当前结果' }];

test('保存回执保护跨64条边界的最新完整turn，steering仍属于activity/result原轮次', () => {
  const value = fixture([...prefix(), ...complete()]);
  const range = conversationTurnRanges(value.session.messages).at(-1)!;
  assert.deepEqual(range, { start: 62, end: 67, complete: true });
  const saved = pageSavedSession(value.session, structuredClone(value.session), value.archived);
  assert.ok(saved.messages[0].historyRef);
  assert.equal(saved.messages[62].text, '当前需求');
  assert.equal(saved.messages[63].activity?.ended, true);
  const blocks = conversationBlocks(saved.messages);
  assert.equal(blocks.at(-1)?.kind, 'assistant');
  assert.deepEqual(blocks.at(-1)?.items.map(item => item.index), [63, 64, 65, 66]);
  assert.equal(saved.messages.length, value.session.messages.length);
});

test('超预算同turn不无限pin，展示仍一个assistant且明确保留同turn来源入口', () => {
  const messages: Message[] = [{ t: 'user', id: 'goal', text: '长任务' }, complete()[1],
    ...Array.from({ length: 190 }, () => ({ t: 'tools' as const, rows: [{ icon: 'read' as const, text: '已读取' }] })),
    { t: 'text', text: '最终结果' }];
  const value = fixture(messages, 'long-turn');
  const saved = pageSavedSession(value.session, value.session, value.archived);
  assert.equal(saved.messages.filter(message => message.historyRef).length, 192);
  const continuation = historyContinuation(saved.messages)!;
  assert.equal(continuation.sameTurn, true);
  assert.equal(continuation.turnStart, 0); assert.equal(continuation.turnEnd, 193);
  assert.equal(continuation.reference.position, 191);
  const blocks = conversationBlocks(saved.messages);
  assert.equal(blocks.filter(block => block.kind === 'assistant').length, 1);
  assert.equal(blocks.filter(block => block.kind === 'history').length, 0);
  assert.equal(blocks[0].continuation?.reference.position, 191);
  assert.equal(blocks[0].items[0].index, 192);
});

test('展示副本最多两页、48k且逐页向前，不修改会话/context或持久化', async () => {
  const messages: Message[] = [{ t: 'user', text: '目标' }, ...Array.from({ length: 255 }, (_, index) => ({ t: 'tools' as const, id: 'm' + index, text: '过程' })), { t: 'text', text: '结果' }];
  const value = fixture(messages, 'view-turn');
  const original = structuredClone(value.paged);
  const calls: number[] = [];
  const view = createTurnHistoryView({ session: value.paged, revision: 'r1' }, async (_session, reference) => {
    calls.push(reference.position); return value.pages.get(reference.page)!;
  });
  await view.loadMore(); assert.equal(view.getSnapshot().continuation?.reference.position, 191);
  await view.loadMore(); assert.equal(view.getSnapshot().continuation?.reference.position, 127);
  await view.loadMore(); assert.equal(view.getSnapshot().continuation?.reference.position, 63);
  assert.equal(view.getSnapshot().messages.filter(message => !message.historyRef).length, 129);
  await view.loadMore(); assert.equal(view.getSnapshot().continuation, undefined);
  assert.deepEqual(calls, [255, 191, 127, 63]);
  assert.deepEqual(value.paged, original);
  assert.ok(view.getSnapshot().messages[192].historyRef, '被逐出展示页退回原引用，不留完整历史副本');
  view.dispose();
});

test('相同source追加stream不丢展示页；pause/session/revision切换屏蔽迟到回执', async () => {
  const value = fixture([...prefix(), ...complete()], 'late-view');
  let resolve!: (items: HistoryPageItem[]) => void;
  const view = createTurnHistoryView({ session: value.paged, revision: 'r1' }, () => new Promise(done => { resolve = done; }));
  const ref = value.paged.messages[0].historyRef!;
  const pending = view.loadMore(ref);
  view.update({ session: { ...value.paged, streamText: '新增流式对象' }, revision: 'r1' });
  resolve(value.pages.get(ref.page)!); await pending;
  assert.equal(view.getSnapshot().messages[0].text, '旧轮');
  const changed = { ...value.paged, streamText: '下一快照' };
  view.update({ session: changed, revision: 'r1' });
  assert.equal(view.getSnapshot().messages[0].text, '旧轮');
  view.reset();
  const stale = view.loadMore(ref);
  view.update({ session: changed, revision: 'r1', paused: true });
  resolve(value.pages.get(ref.page)!); await stale;
  assert.ok(view.getSnapshot().messages[0].historyRef); assert.equal(view.getSnapshot().loading, false);
  view.update({ session: changed, revision: 'r2' });
  const another = view.loadMore(ref);
  view.update({ session: { ...changed, id: 'other' }, revision: 'r2' });
  resolve(value.pages.get(ref.page)!); await another;
  assert.ok(view.getSnapshot().messages[0].historyRef);
  view.dispose();
});

test('超展示预算与过期引用明确失败，不用空内容替换或反复读整段历史', async () => {
  const value = fixture([...prefix(), ...complete()], 'bounded-view');
  const ref = value.paged.messages[0].historyRef!;
  const view = createTurnHistoryView({ session: value.paged }, async () => [{ position: 0, digest: ref.digest, message: { t: 'text', text: 'x'.repeat(48_001) } }]);
  await view.loadMore(ref);
  assert.match(view.getSnapshot().error!, /超过展示预算/);
  assert.ok(view.getSnapshot().messages[0].historyRef);
  await view.loadMore({ ...ref, digest: '0'.repeat(64) });
  assert.match(view.getSnapshot().error!, /来源已变化/);
  view.dispose();
});

type HookResult = ReturnType<typeof import('../components/useTurnHistory').useTurnHistory>;
interface EffectCell { deps: unknown[]; cleanup?: () => void }
interface StoreCell { subscribe: (listener: () => void) => () => void; getSnapshot: () => unknown; value: unknown; cleanup?: () => void }

/** 执行实际hook模块，分离render/layout/passive commit；外部store通知真实触发重新render。 */
function turnHistoryHarness(loadPage: typeof loadHistoryPage = async () => []) {
  const cells: unknown[] = [];
  let cursor = 0, phase = 'idle', renderAgain = false, dirty = false;
  let layout: Array<() => void> = [], passive: Array<() => void> = [];
  let makeOptions: (() => TurnHistoryOptions) | undefined;
  let result: HookResult;
  let renders = 0, notifications = 0, subscriptions = 0, unsubscriptions = 0;
  const changes = (old: EffectCell | undefined, deps: unknown[]) => !old || old.deps.length !== deps.length
    || deps.some((value, index) => !Object.is(value, old.deps[index]));
  const effect = (queue: Array<() => void>, callback: () => (() => void) | void, deps: unknown[]) => {
    const index = cursor++, old = cells[index] as EffectCell | undefined;
    if (changes(old, deps)) queue.push(() => {
      old?.cleanup?.();
      const cleanup = callback();
      cells[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    });
  };
  const react = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
      return [cells[index], (next: unknown) => {
        assert.equal(phase, 'render', '本harness仅允许当前组件的guarded render state更新');
        cells[index] = typeof next === 'function' ? next(cells[index]) : next;
        renderAgain = true;
      }];
    },
    useLayoutEffect(callback: () => (() => void) | void, deps: unknown[]) { effect(layout, callback, deps); },
    useEffect(callback: () => (() => void) | void, deps: unknown[]) { effect(passive, callback, deps); },
    useSyncExternalStore(subscribe: StoreCell['subscribe'], getSnapshot: StoreCell['getSnapshot']) {
      const index = cursor++, old = cells[index] as StoreCell | undefined;
      if (!old || old.subscribe !== subscribe) passive.push(() => {
        old?.cleanup?.();
        const cell: StoreCell = { subscribe, getSnapshot, value: getSnapshot() };
        cells[index] = cell;
        const check = () => {
          assert.notEqual(phase, 'render', 'render阶段不能publish或dispose已订阅view');
          notifications++;
          const value = cell.getSnapshot();
          if (!Object.is(value, cell.value)) { cell.value = value; dirty = true; }
        };
        subscriptions++;
        const unsubscribe = subscribe(check);
        cell.cleanup = () => { unsubscriptions++; unsubscribe(); };
        // React在订阅commit后再核一次，捕捉layout update与subscribe间的变化。
        if (!Object.is(getSnapshot(), getSnapshotAtRender)) dirty = true;
      });
      const getSnapshotAtRender = getSnapshot();
      if (old && old.subscribe === subscribe) old.value = getSnapshotAtRender;
      return getSnapshotAtRender;
    },
  };
  const exports: { useTurnHistory?: (options: TurnHistoryOptions) => HookResult } = {};
  const filename = new URL('../components/useTurnHistory.ts', import.meta.url);
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(code, { exports, AbortController, require: (name: string) => {
    if (name === 'react') return react;
    if (name.endsWith('historyStore')) return { loadHistoryPage: loadPage, mergeHistoryPage };
    if (name.endsWith('historyPaging')) return { historyContinuation, HISTORY_VIEW_CHARACTER_LIMIT, HISTORY_VIEW_PAGE_LIMIT };
    assert.fail('Unexpected hook dependency: ' + name);
  } }, { filename: filename.pathname });
  const render = (input?: TurnHistoryOptions | (() => TurnHistoryOptions)) => {
    if (input) makeOptions = typeof input === 'function' ? input : () => input;
    assert.ok(makeOptions);
    dirty = false;
    let retries = 0;
    do {
      assert.ok(retries++ < 10, 'guarded identity state不能无限render');
      renderAgain = false; cursor = 0; layout = []; passive = []; phase = 'render'; renders++;
      try { result = exports.useTurnHistory!(makeOptions()); }
      finally { phase = 'idle'; }
    } while (renderAgain);
    return result;
  };
  const commitOnce = () => {
    phase = 'commit';
    try {
      for (const callback of layout.splice(0)) callback();
      for (const callback of passive.splice(0)) callback();
    } finally { phase = 'idle'; }
  };
  const commit = () => {
    for (let commits = 0; commits < 12; commits++) {
      commitOnce();
      if (!dirty) return result;
      render();
    }
    assert.fail('重复外部snapshot通知导致Maximum update depth');
  };
  return { render, commit, current: () => result,
    stats: () => ({ renders, notifications, subscriptions, unsubscriptions }),
    dispose() { phase = 'commit'; try { for (const cell of cells) (cell as EffectCell)?.cleanup?.(); } finally { phase = 'idle'; } },
  };
}

function assertCurrentIndexes(value: HookResult, source: Session) {
  assert.equal(value.messages.length, source.messages.length);
  for (const block of conversationBlocks(value.messages)) for (const item of block.items) {
    assert.ok(item.index < source.messages.length, 'Chat taskPreview必须能用当前session安全读取原始索引');
    assert.equal(item.message.text, source.messages[item.index].text, '同索引正文不能来自上一会话/stream');
    assert.equal(item.message.id, source.messages[item.index].id);
  }
}

test('实际hook render/commit：56条A切2条B首次render身份一致，A/B切回与stream缩短均不串索引', () => {
  const a = fixture(Array.from({ length: 56 }, (_, index) => ({ t: index % 2 ? 'text' : 'user', id: 'A-' + index, text: 'A ' + index })), 'session-A').session;
  const b = fixture([{ t: 'user', id: 'B-user', text: 'B问题' }, { t: 'text', id: 'B-result', text: 'B回答' }], 'session-B').session;
  const harness = turnHistoryHarness();
  assertCurrentIndexes(harness.render({ session: a, revision: 'r1' }), a); harness.commit();
  const beforeSwitch = harness.stats();
  assertCurrentIndexes(harness.render({ session: b, revision: 'r1' }), b);
  assert.equal(harness.stats().notifications, beforeSwitch.notifications, '切换render不通知旧订阅者');
  assert.equal(harness.stats().unsubscriptions, beforeSwitch.unsubscriptions, '旧view只在commit清理');
  harness.commit();
  assertCurrentIndexes(harness.render({ session: a, revision: 'r1' }), a); harness.commit();
  assertCurrentIndexes(harness.render({ session: b, revision: 'r1' }), b); harness.commit();
  const shortened = { ...b, messages: [{ t: 'text' as const, id: 'B-short', text: '同身份当前消息' }] };
  assertCurrentIndexes(harness.render({ session: shortened, revision: 'r1' }), shortened);
  harness.commit(); assertCurrentIndexes(harness.current(), shortened);
  for (const options of [{ session: { ...shortened, workspacePath: 'D:/fixture/other' }, revision: 'r1' },
    { session: shortened, revision: 'r2' }, { session: shortened, revision: 'r2', paused: true }]) {
    assertCurrentIndexes(harness.render(options), options.session); harness.commit();
  }
  harness.dispose();
});

test('实际hook空session对象/messages每render重建不重复publish或Maximum update depth', () => {
  const harness = turnHistoryHarness();
  const empty = () => ({ session: fixture([], 'empty-session').session });
  harness.render(empty); harness.commit();
  const initial = harness.stats();
  for (let index = 0; index < 30; index++) { harness.render(empty); harness.commit(); }
  assert.equal(harness.stats().renders - initial.renders, 30, '每次输入render仅一次，不因layout update自激循环');
  assert.equal(harness.stats().notifications, initial.notifications, '等价空snapshot不通知订阅');
  harness.current().reset(); harness.commit();
  assert.equal(harness.stats().notifications, initial.notifications, '空view reset也不产生等价通知');
  harness.dispose();
  const view = createTurnHistoryView(empty());
  let notifications = 0;
  view.subscribe(() => { notifications++; });
  const snapshot = view.getSnapshot();
  for (let index = 0; index < 30; index++) view.update(empty());
  assert.equal(view.getSnapshot(), snapshot); assert.equal(notifications, 0);
  view.dispose();
});

test('实际hook在commit才abort旧view，切回不接纳迟到页，暂停/修订同样隔离且旧动作不可重读', async () => {
  const value = fixture([...prefix(), ...complete()], 'loading-A');
  const other = fixture([{ t: 'user', text: 'B问题' }, { t: 'text', text: 'B结果' }], 'loading-B').session;
  const pending: Array<{ signal?: AbortSignal; resolve: (items: HistoryPageItem[]) => void }> = [];
  let calls = 0;
  const harness = turnHistoryHarness((_session, _ref, signal) => {
    calls++; return new Promise(resolve => { pending.push({ signal, resolve }); });
  });
  harness.render({ session: value.paged, revision: 'r1' }); harness.commit();
  const old = harness.current();
  const request = old.loadMore();
  harness.render({ session: other, revision: 'r1' });
  assert.equal(pending[0].signal?.aborted, false, 'render还可能放弃，不提前dispose当前view');
  harness.commit(); assert.equal(pending[0].signal?.aborted, true);
  harness.render({ session: value.paged, revision: 'r1' }); harness.commit();
  const reference = value.paged.messages[0].historyRef!;
  pending[0].resolve(value.pages.get(reference.page)!); await request;
  harness.render(); harness.commit();
  assert.ok(harness.current().messages[0].historyRef, 'A→B→A不能把旧A页注入新Aview');
  await old.loadMore(); assert.equal(calls, 1, '卸载view遗留动作不得再次读取');
  for (const options of [{ session: value.paged, revision: 'r1', paused: true }, { session: value.paged, revision: 'r2' }]) {
    const inFlight = harness.current().loadMore(reference);
    harness.render(options); harness.commit();
    const item = pending.at(-1)!;
    assert.equal(item.signal?.aborted, true);
    item.resolve(value.pages.get(reference.page)!); await inFlight;
    assert.ok(harness.current().messages[0].historyRef);
    if (options.paused) { harness.render({ session: value.paged, revision: 'r1' }); harness.commit(); }
  }
  harness.dispose();
});

test('实际hook相同身份stream首次render用当前messages投影并保两页，淘汰页显式ref仍可重读', async () => {
  const messages: Message[] = [{ t: 'user', text: '目标' }, ...Array.from({ length: 255 }, (_, index) => ({ t: 'tools' as const, id: 'step-' + index, text: '过程' })), { t: 'text', text: '旧结果' }];
  const value = fixture(messages, 'stream-pages');
  let calls = 0;
  const harness = turnHistoryHarness(async (_session, reference) => { calls++; return value.pages.get(reference.page)!; });
  harness.render({ session: value.paged, revision: 'r1' }); harness.commit();
  for (let index = 0; index < 2; index++) { await harness.current().loadMore(); harness.render(); harness.commit(); }
  assert.equal(harness.current().messages.filter(message => !message.historyRef).length, 129);
  const stream = { ...value.paged, streamText: '流式更新', messages: [...value.paged.messages.slice(0, -1),
    { t: 'text' as const, id: 'new-result', text: '新结果' }, { t: 'user' as const, id: 'new-steering', text: '新要求' }] };
  const first = harness.render({ session: stream, revision: 'r1' });
  assert.equal(first.messages.length, 258); assert.equal(first.messages[256].text, '新结果'); assert.equal(first.messages[257].text, '新要求');
  assert.equal(first.messages[128].id, value.session.messages[128].id, 'stream render不清已读两页');
  harness.commit(); assert.equal(harness.current().messages[128].id, value.session.messages[128].id);
  for (let index = 0; index < 2; index++) { await harness.current().loadMore(); harness.render(); harness.commit(); }
  assert.equal(harness.current().continuation, undefined);
  assert.equal(harness.current().messages.filter(message => message.historyRef).length, 128);
  const block = conversationBlocks(harness.current().messages).find(block => block.continuation)!;
  const reference = block.continuation!.reference;
  assert.equal(reference.position, 255, 'global continuation消失后仍保留被淘汰页同turn入口');
  await harness.current().loadMore(reference); harness.render(); harness.commit();
  assert.equal(calls, 5); assert.equal(harness.current().messages[reference.position].id, value.session.messages[reference.position].id);
  assert.equal(harness.current().messages.filter(message => message.historyRef).length, 128, '重读仍只常驻两页');
  harness.dispose();
});
