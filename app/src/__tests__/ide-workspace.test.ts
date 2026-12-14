import test from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../data/types';
import { ideSessionAction, ideSessionRevision, type IdeWorkspaceStore } from '../api/ideWorkspace';
import { createIdeControls } from '../api/ideControls';

const root = 'D:/fixture/ide-workspace';
function session(id = 'one', path = root): Session {
  return { id, title: '原会话', workspacePath: path, model: 'model-one', status: 'done', badge: ['done', '完成'],
    time: '', meta: '', chips: [], files: [], messages: [{ t: 'user', text: '第一个目标' }, { t: 'agent', text: '完成' },
      { t: 'user', text: '第二个目标' }, { t: 'agent', text: '完成二' }] };
}
function storage(work = [session()]) {
  let raw = JSON.stringify({ work, code: [{ id: 'untouched' }] });
  let conflict = false;
  const store: IdeWorkspaceStore = { read: async () => raw,
    compare: async (expected, value) => {
      assert.equal(expected, raw);
      if (conflict) return { swapped: false };
      raw = value; return { swapped: true };
    }, hydrate: async value => structuredClone(value), id: () => 'fork-one' };
  return { store, saved: () => JSON.parse(raw), rejectWrite: () => { conflict = true; } };
}
test('会话操作保留项目隔离、其他模式与并发修订', async () => {
  const data = storage([session(), session('other', root + '-other')]);
  const call = (action: string, fields: Record<string, unknown> = {}) => ideSessionAction(root, { action, sessionId: 'one',
    revision: ideSessionRevision(data.saved().work.find((item: Session) => item.id === 'one')), ...fields }, data.store);
  const listed = await call('sessionList'); assert.equal((listed.sessions as unknown[]).length, 1);
  await call('sessionRename', { title: '新的名称' }); assert.equal(data.saved().work[0].title, '新的名称');
  await call('sessionPin', { pinned: true }); assert.equal(data.saved().work[0].pinned, true);
  await call('sessionArchive', { archived: true }); assert.ok(data.saved().work[0].archivedAt);
  assert.equal(((await call('sessionList')).sessions as unknown[]).length, 0);
  assert.equal(((await call('sessionList', { archived: true })).sessions as unknown[]).length, 1);
  await call('sessionArchive', { archived: false }); assert.equal(data.saved().work[0].archivedAt, undefined);
  await assert.rejects(call('sessionRename', { title: 'x', revision: 'stale' }), /变化/);
  data.rejectWrite(); await assert.rejects(call('sessionRename', { title: '冲突' }), /其他窗口/);
  assert.equal(data.saved().work[0].title, '新的名称');
  assert.equal(data.saved().work[1].id, 'other'); assert.equal(data.saved().code[0].id, 'untouched');
});
test('导出、从用户消息分叉和删除复用共享合同', async () => {
  const data = storage();
  const revision = ideSessionRevision(data.saved().work[0]);
  const output = await ideSessionAction(root, { action: 'sessionExport', sessionId: 'one', revision }, data.store);
  assert.match(String(output.content), /第一个目标/); assert.match(String(output.content), /第二个目标/);
  const fork = await ideSessionAction(root, { action: 'sessionFork', sessionId: 'one', revision, index: 2 }, data.store);
  assert.equal(fork.sessionId, 'fork-one'); assert.equal(data.saved().work[0].messages.length, 2);
  assert.equal(data.saved().work[1].messages.length, 4);
  await ideSessionAction(root, { action: 'sessionDelete', sessionId: 'one', revision }, data.store);
  assert.deepEqual(data.saved().work.map((item: Session) => item.id), ['fork-one']);
});
test('错误身份、运行会话、越界切点和大导出不能静默接受', async () => {
  const original = session(); const data = storage([original]);
  const base = { action: 'sessionFork', sessionId: 'one', revision: ideSessionRevision(original) };
  await assert.rejects(ideSessionAction(root + '-other', base, data.store), /不属于/);
  for (const index of [-1, 1, 99, 1.2]) await assert.rejects(ideSessionAction(root, { ...base, index }, data.store));
  await assert.rejects(ideSessionAction(root, { ...base, action: 'sessionRename', title: '' }, data.store));
  const running = { ...original, status: 'run' as const };
  await assert.rejects(ideSessionAction(root, { ...base, revision: ideSessionRevision(running) }, storage([running]).store), /仍在执行/);
  await assert.rejects(ideSessionAction(root, base, storage([original, original]).store), /不存在/);
  const large = { ...original, messages: Array.from({ length: 4 }, () => ({ t: 'agent' as const, text: '中'.repeat(30000) })) };
  await assert.rejects(ideSessionAction(root, { ...base, action: 'sessionExport', revision: ideSessionRevision(large) }, storage([large]).store), /较大/);
});
test('控制分流保留审批并一次消费追加要求', async () => {
  const frames = [{ type: 'steer', text: '使用中文' }, { type: 'approval', approvalId: 'one', decision: 'approve' }].map(item => JSON.stringify(item));
  const events: Record<string, unknown>[] = [];
  const controls = createIdeControls({ signal: new AbortController().signal, poll: () => frames.shift(), emit: event => events.push(event) });
  assert.match(controls.approval()!, /approvalId/); assert.deepEqual(controls.steering(), ['使用中文']);
  assert.deepEqual(controls.steering(), []); assert.equal(events.length, 1);
});
test('计划确认包含反馈且拒绝迟到计划和取消', async () => {
  for (const decision of ['approve', 'reject']) {
    const frames: string[] = [];
    const controls = createIdeControls({ signal: new AbortController().signal, poll: () => frames.shift(), emit: event => {
      frames.push(JSON.stringify({ type: 'plan', planId: event.planId, decision, note: '先加测试' }));
    } });
    const result = await controls.plan({ summary: '计划', steps: ['修改', '验证'] }); assert.equal(result.kind, decision);
    if (result.kind === 'reject') assert.equal(result.note, '先加测试');
  }
  const controller = new AbortController();
  const stale = createIdeControls({ signal: controller.signal,
    poll: () => JSON.stringify({ type: 'plan', planId: 'stale', decision: 'approve' }), emit: () => {} });
  await assert.rejects(stale.plan({ summary: '', steps: [] }), /格式无效|失效/);
  controller.abort(); assert.throws(() => stale.steering());
});
test('等待计划回执时可取消，且超时拒绝不会放行执行', async () => {
  const frames: string[] = [];
  const pending = createIdeControls({ signal: new AbortController().signal, poll: () => frames.shift(), emit: event => {
    setTimeout(() => frames.push(JSON.stringify({ type: 'plan', planId: event.planId, decision: 'approve' })), 5);
  } });
  assert.equal((await pending.plan({ summary: '等待用户', steps: ['验证'] })).kind, 'approve');
  const controller = new AbortController();
  const cancelled = createIdeControls({ signal: controller.signal, poll: () => null, emit: () => { setTimeout(() => controller.abort(new Error('测试取消')), 5); } });
  await assert.rejects(cancelled.plan({ summary: '等待', steps: [] }), /测试取消/);
  const originalNow = Date.now;
  let calls = 0;
  Date.now = () => ++calls < 3 ? 0 : 31 * 60_000;
  try {
    const timeout = createIdeControls({ signal: new AbortController().signal, poll: () => null, emit: () => {} });
    assert.deepEqual(await timeout.plan({ summary: '', steps: [] }), { kind: 'reject', note: '计划确认已超时' });
  } finally { Date.now = originalNow; }
  for (const content of ['', 'a'.repeat(4001)]) {
    let used = false;
    const invalid = createIdeControls({ signal: new AbortController().signal, emit: () => {},
      poll: () => used ? null : (used = true, JSON.stringify({ type: 'steer', text: content })) });
    assert.throws(() => invalid.steering(), /超过限制/);
  }
});
