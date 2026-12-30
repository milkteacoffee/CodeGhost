import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PENDING_TASKS, MAX_PENDING_CONTENT_BYTES, movePendingTask, nextPendingTask,
  pendingTaskLimit, restorePendingTasks, samePendingModel, type PendingTask } from '../api/pendingTaskQueue';
import { normalizeTaskExecution, taskExecutionInstructions, TASK_INSTRUCTION_LIMIT } from '../api/taskExecutionConfig';
import { prepareSessionTurn } from '../api/sessionTurn';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { forkSession } from '../api/sessionFork';
import type { Session } from '../data/types';

test('排队后换服务商、换模型或缺少本次选择都必须先确认', () => {
  const route = { providerId: 'local-a', model: 'model-a' };
  assert.equal(samePendingModel({ ...route }, route), true);
  assert.equal(samePendingModel(undefined, route), false);
  assert.equal(samePendingModel(route, { ...route, providerId: 'local-b' }), false);
  assert.equal(samePendingModel(route, { ...route, model: 'model-b' }), false);
});

const task = (index: number): PendingTask => ({ id: String(index), text: '任务' + index, time: '12:00',
  workspacePath: 'D:/fixture', executionMode: 'fullauto', paused: false, attachments: [], references: [] });
const session: Session = { id: 'fixture', title: '合成会话', model: 'fixture', time: '',
  status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [],
  messages: [{ t: 'user', text: 'OLD_CONTEXT' }, { t: 'text', text: 'OLD_REPLY' }], turnCount: 2 };

test('许愿排队保留本次设置，恢复后暂停，不把无效目标或上限降级为普通自动任务', () => {
  const wish = { minutes: 5, tokens: 60000 };
  const restored = restorePendingTasks(JSON.parse(JSON.stringify([
    { ...task(1), wish }, task(2), { ...task(3), wish, text: '   ' },
    { ...task(4), wish: { ...wish, tokens: 0 } }, { ...task(5), wish: null },
  ])));
  assert.deepEqual(restored, [{ ...task(1), paused: true, wish }, { ...task(2), paused: true }]);
  assert.equal(nextPendingTask(restored, () => 'same', () => false), undefined);
});

test('队列接受200条，201条不丢输入，附件总量有界', () => {
  const items = Array.from({ length: MAX_PENDING_TASKS }, (_, index) => task(index));
  assert.equal(pendingTaskLimit(items.slice(1), task(201)), '');
  assert.match(pendingTaskLimit(items, task(201)), /200/);
  const huge = { ...task(1), text: 'a'.repeat(MAX_PENDING_CONTENT_BYTES / 2 + 1) };
  assert.match(pendingTaskLimit([], huge), /128MiB/);
  assert.equal(pendingTaskLimit([], { ...task(2), attachments: [{
    name: 'a', path: 'a', kind: 'text', mime: 'text/plain', size: 1, content: 'a',
  }] }), '');
});

test('排序支持首尾与200项移动，开始准备的任务不能移动', () => {
  const items = Array.from({ length: 200 }, (_, index) => task(index));
  assert.equal(movePendingTask(items, '199', '0')[0].id, '199');
  assert.equal(movePendingTask(items, '0', '199').at(-1)?.id, '0');
  assert.equal(items[0].id, '0');
  for (const [source, target] of [['missing', '0'], ['0', 'missing'], ['0', '0']]) {
    assert.deepEqual(movePendingTask(items, source, target), items);
  }
  const locked = [{ ...task(0), starting: true }, task(1)];
  assert.deepEqual(movePendingTask(locked, '0', '1'), locked);
  assert.deepEqual(movePendingTask(locked, '1', '0'), locked);
});

test('调度保持同会话顺序，不越过准备项，允许其他会话与暂停跳过', () => {
  const items = [{ ...task(0), starting: true, owner: 'a' },
    { ...task(1), owner: 'a' }, { ...task(2), owner: 'b' }];
  assert.equal(nextPendingTask(items, item => item.owner, () => false)?.id, '2');
  assert.equal(nextPendingTask(items, item => item.owner, () => true), undefined);
  assert.equal(nextPendingTask([{ ...items[0], paused: true }, ...items.slice(1)],
    item => item.owner, () => false)?.id, '1');
  assert.equal(nextPendingTask([], () => 'a', () => false), undefined);
});

test('重启只恢复合法任务且全部暂停，不自动执行损坏数据', () => {
  assert.deepEqual(restorePendingTasks(null), []);
  const invalid = [null, false, {}, { ...task(1), id: 3 }, { ...task(2), text: 3 },
    { ...task(3), workspacePath: null }, { ...task(4), time: 5 }, { ...task(5), executionMode: 'root' },
    { ...task(6), attachments: null }, { ...task(7), references: null },
    { ...task(8), attachments: [{}] }, { ...task(9), references: [null] },
    { ...task(10), references: [{ text: 2 }] }];
  assert.deepEqual(restorePendingTasks(invalid), []);
  assert.equal(restorePendingTasks([task(0), task(0)])[0].paused, true);
  assert.equal(restorePendingTasks([task(0), task(0)]).length, 1);
  assert.equal(restorePendingTasks(Array.from({ length: 201 }, (_, index) => task(index))).length, 200);
  const attachment = { name: 'a', path: 'a', kind: 'text' as const, mime: 'text/plain', size: 1, content: 'a' };
  assert.deepEqual(restorePendingTasks([{ ...task(1), attachments: [attachment],
    references: [{ text: 'quoted', messageId: 'm' }] }])[0].attachments, [attachment]);
});

test('目标配置默认、边界与提示不会授予额外权限', () => {
  assert.equal(taskExecutionInstructions(), '');
  assert.deepEqual(normalizeTaskExecution({ roundBudget: NaN }), normalizeTaskExecution());
  assert.equal(normalizeTaskExecution({ roundBudget: -1 }).roundBudget, 1);
  assert.equal(normalizeTaskExecution({ roundBudget: 999 }).roundBudget, 200);
  assert.equal(normalizeTaskExecution({ roundBudget: 12.9 }).roundBudget, 12);
  const value = normalizeTaskExecution({ goal: 'x'.repeat(5000), acceptance: '真实测试通过',
    contextNotes: '固定资料', contextMode: 'current-task' });
  assert.equal(value.goal.length, TASK_INSTRUCTION_LIMIT);
  assert.equal(value.contextMode, 'current-task');
  const instructions = taskExecutionInstructions(value);
  for (const term of ['持久目标', '完成标准', '固定资料', '当前用户请求优先', '费用上限', '不是无限自动运行授权']) {
    assert.ok(instructions.includes(term), term);
  }
});

test('仅当前任务不发送历史或记忆、不压缩删除历史，重试仍保留上下文', async () => {
  const patches: Partial<Session>[] = [];
  const deps = { persist: (patch: Partial<Session>) => { patches.push(patch); } };
  const context = { session, providerId: 'qwen', model: 'fixture' };
  const isolated = await prepareSessionTurn({ text: '新任务', contextMode: 'current-task' }, context, deps);
  assert.deepEqual(isolated.history, []);
  assert.equal(isolated.messages, session.messages);
  assert.equal(isolated.memory, undefined);
  assert.equal(isolated.workingStateMessage, undefined);
  assert.equal(isolated.continuationState, undefined);
  assert.equal(patches[0].turnCount, 3);
  assert.equal(patches[0].messages, undefined);
  for (const input of [{ text: '重试', retry: true }, { text: '继续', continuation: true }]) {
    const turn = await prepareSessionTurn({ ...input, contextMode: 'current-task' }, context, deps);
    assert.match(JSON.stringify(turn.history), /OLD_CONTEXT/);
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(prepareSessionTurn({ text: '取消', contextMode: 'current-task' },
    { ...context, signal: controller.signal }, deps));
  const later = new AbortController();
  await assert.rejects(prepareSessionTurn({ text: '取消', contextMode: 'current-task' },
    { ...context, signal: later.signal }, { persist: () => { later.abort(); } }));
});

test('任务配置与队列随会话落盘，分叉不复制未执行任务', () => {
  const source = { ...session, taskExecution: normalizeTaskExecution({ goal: '持久目标' }),
    pendingTasks: [task(1)] };
  const saved = JSON.parse(serializeSessionStorage({ work: [source] })).work[0];
  assert.deepEqual(normalizeTaskExecution(saved.taskExecution), source.taskExecution);
  assert.deepEqual(saved.pendingTasks, source.pendingTasks);
  const forked = forkSession(source, { id: 'new', messageIndex: 0 });
  assert.equal(forked.session.pendingTasks, undefined);
  assert.deepEqual(forked.session.taskExecution, source.taskExecution);
});
