// 覆盖会话级分叉：切点校验、上下文截断、元数据、运行态拒绝与血缘追踪。
// 核心约束：分叉是独立会话，且不得在运行态分叉造成同目录并发写入。
import assert from 'node:assert/strict';

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as unknown as Storage;
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as Window & typeof globalThis;

const { canForkSession, forkableIndexes, defaultForkTitle, forkSession, forkWorkspaceNote, forkLineage } = await import('../api/sessionFork');

const msg = (t: string, text: string, id?: string) => ({ t, text, id });
const base = {
  id: 'origin', title: '重构权限层', model: 'm', time: '10:00', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: 'D:/proj',
  messages: [
    msg('user', '帮我重构权限层', 'm1'),
    msg('agent', '好的，我先看代码', 'm2'),
    msg('tools', '读取文件', 'm3'),
    msg('user', '再补充测试', 'm4'),
    msg('agent', '已补充', 'm5'),
  ],
} as never;

// ── canForkSession ───────────────────────────────────────────────
assert.deepEqual(canForkSession({ status: 'done' }), { allowed: true }, '已完成会话可分叉');
assert.deepEqual(canForkSession({ status: 'err' }), { allowed: true }, '出错会话可分叉（便于回到出错前）');
const running = canForkSession({ status: 'run' });
assert.equal(running.allowed, false, '运行态禁止分叉');
assert.ok(running.reason?.includes('正在运行'), '说明拒绝原因');
const streaming = canForkSession({ status: 'done', streamText: '正在输出' });
assert.equal(streaming.allowed, false, '仍有流式输出时禁止分叉');

// ── forkableIndexes ──────────────────────────────────────────────
assert.deepEqual(forkableIndexes((base as { messages: never[] }).messages), [0, 3], '只有用户消息可作为切点');

// ── defaultForkTitle ─────────────────────────────────────────────
assert.equal(defaultForkTitle(base as never, 0), '重构权限层（分叉 · 起点）', '首个用户消息标为起点');
assert.equal(defaultForkTitle(base as never, 3), '重构权限层（分叉 · 第 2 轮前）', '后续按轮次编号');
assert.ok(defaultForkTitle({ ...(base as object), title: '' } as never, 0).startsWith('会话'), '无标题时用兜底名');

// ── forkSession 正常路径 ─────────────────────────────────────────
const forked = forkSession(base as never, { messageIndex: 3, id: 'fork-1' });
assert.equal(forked.session.id, 'fork-1', '使用指定 id');
assert.equal(forked.session.parentSessionId, 'origin', '记录来源会话');
assert.equal(forked.session.workspacePath, 'D:/proj', '沿用原工作区');
assert.equal(forked.keptMessages, 3, '保留切点之前的消息');
assert.equal(forked.droppedMessages, 2, '丢弃切点及其之后的消息');
assert.deepEqual(forked.session.messages.map(m => m.id), ['m1', 'm2', 'm3'], '保留内容为切点之前');
assert.equal(forked.session.forkOrigin?.sessionId, 'origin', '记录分叉来源');
assert.equal(forked.session.forkOrigin?.messageIndex, 3, '记录切点下标');
assert.equal(forked.session.forkOrigin?.messageId, 'm4', '记录切点消息 id，便于重排后追溯');
assert.equal(forked.session.status, 'done', '分叉会话初始为完成态');
assert.equal(forked.session.attention, false, '不继承中断提醒');
assert.equal(forked.session.archivedAt, undefined, '不继承归档状态');
assert.equal(forked.session.streamText, '', '清空流式文本');
assert.equal(forked.session.startedAt, undefined, '不继承上一轮开始时间');
assert.equal(forked.session.updatedAt, forked.session.createdAt, '创建与更新时间一致');
assert.deepEqual(forked.session.badge, ['done', '分叉'], '标记为分叉会话');
assert.ok(forked.session.meta.includes('重构权限层'), 'meta 说明来源');

// 分叉必须与来源隔离：改分叉不改原会话，反之亦然。
assert.notEqual(forked.session.messages, base.messages, '消息数组不共享引用');
forked.session.messages.push(msg('user', '新的追问'));
assert.equal((base as { messages: unknown[] }).messages.length, 5, '修改分叉不影响原会话');
(base as { messages: unknown[] }).messages.push(msg('user', '原会话继续'));
assert.equal(forked.session.messages.filter(m => m.text === '原会话继续').length, 0, '修改原会话不影响分叉');
(base as { messages: unknown[] }).messages.pop();

// 历史消息不得携带 live 标记。
const liveBase = { ...(base as object), messages: [msg('user', '问题', 'l1'), { ...msg('tools', '工具', 'l2'), live: true }] } as never;
const liveFork = forkSession(liveBase, { messageIndex: 2, id: 'fork-live' });
assert.ok(liveFork.session.messages.every(message => !message.live), '分叉消息不带 live 标记');

// ── 切点校验 ─────────────────────────────────────────────────────
assert.throws(() => forkSession(base as never, { messageIndex: 1, id: 'x' }), /用户消息作为分叉起点/, '拒绝以 Agent 回复为切点');
assert.throws(() => forkSession(base as never, { messageIndex: 2, id: 'x' }), /用户消息作为分叉起点/, '拒绝以工具记录为切点');
assert.throws(() => forkSession(base as never, { messageIndex: 99, id: 'x' }), /超出会话范围/, '拒绝越界下标');
assert.throws(() => forkSession(base as never, { messageIndex: -1, id: 'x' }), /超出会话范围/, '拒绝负下标');
assert.throws(() => forkSession(base as never, { messageIndex: 1.5, id: 'x' }), /超出会话范围/, '拒绝非整数下标');
assert.throws(() => forkSession({ ...(base as object), status: 'run' } as never, { messageIndex: 3, id: 'x' }), /正在运行/, '运行态拒绝分叉');

// index === messages.length 表示整段保留（末尾分叉）。
const whole = forkSession(base as never, { messageIndex: 5, id: 'fork-all' });
assert.equal(whole.keptMessages, 5, '末尾分叉保留全部消息');
assert.equal(whole.droppedMessages, 0, '末尾分叉不丢弃');
assert.equal(whole.session.forkOrigin?.messageId, undefined, '末尾分叉无边界消息');

// 从第一条用户消息处分叉：得到空上下文（等价于全新会话）。
const empty = forkSession(base as never, { messageIndex: 0, id: 'fork-empty' });
assert.equal(empty.keptMessages, 0, '首条处分叉无历史');
assert.equal(empty.droppedMessages, 5, '其余全部丢弃');
assert.equal(empty.session.forkOrigin?.messageId, 'm1', '仍记录切点消息');

// 空会话分叉应明确报错。
assert.throws(() => forkSession({ ...(base as object), messages: [] } as never, { messageIndex: 0, id: 'x' }), /空会话/, '空会话拒绝分叉');

// ── 自定义标题 ───────────────────────────────────────────────────
const titled = forkSession(base as never, { messageIndex: 3, id: 'fork-t', title: '  我的分支  ' });
assert.equal(titled.session.title, '我的分支', '自定义标题被清理');
assert.ok(forkSession(base as never, { messageIndex: 3, id: 'f', title: '   ' }).session.title.includes('分叉'), '空白标题回退到默认名');

// ── forkWorkspaceNote ────────────────────────────────────────────
assert.equal(forkWorkspaceNote(base as never, []), undefined, '无并发会话时无提示');
assert.equal(forkWorkspaceNote({ ...(base as object), workspacePath: '' } as never, []), '原会话未绑定工作区，分叉后需要重新选择目录。', '未绑定工作区时提示');
const note = forkWorkspaceNote(base as never, [
  { ...(base as object), id: 'other', status: 'run', workspacePath: 'D:/proj' } as never,
  { ...(base as object), id: 'elsewhere', status: 'run', workspacePath: 'D:/other' } as never,
]);
assert.ok(note?.includes('1 个会话在运行'), '只统计同目录的运行会话');
assert.ok(note?.includes('避免同时修改相同文件'), '给出可操作建议');

// ── forkLineage ──────────────────────────────────────────────────
const a = { ...(base as object), id: 'A', parentSessionId: undefined } as never;
const b = { ...(base as object), id: 'B', parentSessionId: 'A' } as never;
const c = { ...(base as object), id: 'C', parentSessionId: 'B' } as never;
assert.deepEqual(forkLineage(c, [a, b, c]).map(s => s.id), ['A', 'B', 'C'], '血缘从根到当前排序');
assert.deepEqual(forkLineage(a, [a]).map(s => s.id), ['A'], '根会话只有自身');
assert.deepEqual(forkLineage(c, [c]).map(s => s.id), ['C'], '父会话缺失时只返回自身');
// 环状引用不能死循环。
const loop1 = { ...(base as object), id: 'L1', parentSessionId: 'L2' } as never;
const loop2 = { ...(base as object), id: 'L2', parentSessionId: 'L1' } as never;
assert.equal(forkLineage(loop1, [loop1, loop2]).length, 2, '环状血缘不会无限循环');

console.log('session-fork 全部断言通过');
