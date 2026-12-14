import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendScheduledRun, emptyScheduledTaskData, localTaskTimeZone, MAX_SCHEDULED_RUNS,
  nextScheduledTime, parseScheduledTaskData, scheduledTimeLabel, validateScheduledTaskDraft,
  type ScheduledTaskDraft, type ScheduledTaskData, type ScheduledTask } from '../api/scheduledTaskTypes';
import { ScheduledTaskStore } from '../api/scheduledTaskStore';
import { ScheduledTaskScheduler, type ScheduledExecutionResult } from '../api/scheduledTaskScheduler';
import { backgroundWork } from '../api/backgroundWork';

const draft = (): ScheduledTaskDraft => ({ name: '项目检查', prompt: '只读检查最近改动', workspace: 'D:/fixture/project',
  providerId: 'fixture', model: 'fixture-text', schedule: { kind: 'daily', time: '09:00' },
  allowWrite: false, budget: 1, timeoutMinutes: 10 });
const now = new Date(2026, 10, 8, 8, 0).getTime();
const task = (patch: Partial<ScheduledTask> = {}): ScheduledTask => ({ ...draft(), id: 'task-1', enabled: true,
  nextRunAt: now + 60_000, timeZone: localTaskTimeZone(), updatedAt: now, ...patch });
function memoryStore(data: ScheduledTaskData | null = null) {
  let raw = data ? JSON.stringify(data) : null;
  let writes = 0;
  let fail = false;
  let conflicts = 0;
  const store = new ScheduledTaskStore({ read: async () => raw, exchange: async (expected, value) => {
    writes++;
    if (fail) { throw new Error('fixture disk full'); }
    if (conflicts-- > 0 || raw !== expected) { return { swapped: false }; }
    raw = value; return { swapped: true };
  } });
  return { store, raw: () => raw, writes: () => writes, setRaw: (value: string) => { raw = value; },
    fail: (value: boolean) => { fail = value; }, conflict: (value: number) => { conflicts = value; } };
}
async function settled(store: ScheduledTaskStore) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!store.getSnapshot().runs.some(run => run.status === 'running')) { return; }
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('运行未收尾');
}
async function harness(execute?: (signal: AbortSignal) => Promise<ScheduledExecutionResult>) {
  const memory = memoryStore({ ...emptyScheduledTaskData(), tasks: [task()] });
  let clock = now, busy = false, zone = localTaskTimeZone(), calls = 0;
  const scheduler = new ScheduledTaskScheduler(memory.store, { now: () => clock, timeZone: () => zone,
    busy: () => busy, execute: async (_task, _run, signal) => {
      calls++; return execute ? execute(signal) : { success: true, summary: '合成执行已结束' };
    } });
  await scheduler.initialize();
  return { ...memory, scheduler, calls: () => calls, clock: (value: number) => { clock = value; },
    busy: (value: boolean) => { busy = value; }, zone: (value: string) => { zone = value; } };
}

test('后台管理取消真实定时执行，任务落盘收尾后释放更新阻塞', async () => {
  const fixture = await harness(signal => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve({ success: false, summary: '已停止' }), { once: true });
  }));
  await fixture.scheduler.runNow('task-1');
  const work = backgroundWork.getSnapshot().work[0];
  assert.equal(work.kind, 'scheduled');
  assert.equal(work.workspacePath, draft().workspace);
  backgroundWork.stop(work.id);
  await settled(fixture.store); await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.store.getSnapshot().runs[0].status, 'cancelled');
  assert.equal(backgroundWork.getSnapshot().work.length, 0);
});

test('单次、每天、每周在本地自然日计算，不立即重跑同一时刻', () => {
  assert.equal(nextScheduledTime({ kind: 'once', at: now + 1 }, now), now + 1);
  assert.equal(nextScheduledTime({ kind: 'once', at: now }, now), null);
  assert.equal(nextScheduledTime({ kind: 'daily', time: '09:00' }, now), new Date(2026, 10, 8, 9).getTime());
  const today = new Date(2026, 10, 8, 9).getTime();
  assert.equal(nextScheduledTime({ kind: 'daily', time: '09:00' }, today), new Date(2026, 10, 9, 9).getTime());
  assert.equal(nextScheduledTime({ kind: 'weekly', time: '09:00', weekday: 0 }, today), new Date(2026, 10, 15, 9).getTime());
  assert.equal(scheduledTimeLabel({ kind: 'daily', time: '09:00' }), '每天 09:00');
  assert.equal(scheduledTimeLabel({ kind: 'weekly', time: '09:00', weekday: 1 }), '每周一 09:00');
  assert.ok(scheduledTimeLabel({ kind: 'once', at: now }).length > 5);
});

test('跨月和夏令时采用日历，不使用固定24小时累加', () => {
  const original = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const start = new Date(2026, 2, 7, 9).getTime();
    const next = nextScheduledTime({ kind: 'daily', time: '09:00' }, start)!;
    assert.equal(new Date(next).getHours(), 9);
    assert.equal(next - start, 23 * 3600_000);
    assert.equal(nextScheduledTime({ kind: 'daily', time: '09:00' }, new Date(2026, 11, 31, 12).getTime()),
      new Date(2027, 0, 1, 9).getTime());
  } finally { if (original === undefined) { delete process.env.TZ; } else { process.env.TZ = original; } }
});

test('校验输入、路径、预算和损坏状态，绝不清空旧数据', () => {
  validateScheduledTaskDraft(draft());
  validateScheduledTaskDraft({ ...draft(), workspace: '\\\\fixture-server\\share' });
  const invalid = [ { name: '' }, { prompt: 'x'.repeat(12001) }, { workspace: 'relative' }, { budget: 0 },
    { budget: Infinity }, { timeoutMinutes: 1.5 }, { timeoutMinutes: 61 }, { allowWrite: 'yes' },
    { schedule: { kind: 'other' } }, { schedule: { kind: 'daily', time: '24:10' } },
    { schedule: { kind: 'weekly', time: '09:00', weekday: 7 } }, { schedule: { kind: 'once', at: NaN } } ];
  for (const patch of invalid) { assert.throws(() => validateScheduledTaskDraft({ ...draft(), ...patch } as ScheduledTaskDraft)); }
  assert.deepEqual(parseScheduledTaskData(null), emptyScheduledTaskData());
  for (const raw of ['{', '{}', 'null', JSON.stringify({ ...emptyScheduledTaskData(), tasks: [task(), task()] }),
    JSON.stringify({ ...emptyScheduledTaskData(), tasks: [task({ nextRunAt: null })] }),
    JSON.stringify({ ...emptyScheduledTaskData(), runs: [{ id: 'invalid' }] })]) {
    assert.throws(() => parseScheduledTaskData(raw));
  }
});

test('保存编辑、暂停、删除与监听；凭据和过去单次日期拒绝', async () => {
  const memory = memoryStore(); let notices = 0;
  const unsubscribe = memory.store.subscribe(() => { notices++; });
  await memory.store.refresh();
  const id = await memory.store.save(draft());
  assert.equal(memory.store.getSnapshot().tasks[0].id, id);
  assert.equal(memory.store.getSnapshot().tasks[0].enabled, true);
  await memory.store.pause(id);
  assert.equal(memory.store.getSnapshot().tasks[0].enabled, false);
  await memory.store.save({ ...draft(), name: '已编辑' }, id);
  assert.equal(memory.store.getSnapshot().tasks[0].name, '已编辑');
  await assert.rejects(memory.store.save({ ...draft(), schedule: { kind: 'once', at: 1 } }), /晚于/);
  await assert.rejects(memory.store.save({ ...draft(), prompt: 'sk-' + 'A'.repeat(48) }), /密钥/);
  await memory.store.remove(id); await memory.store.pause('missing');
  await assert.rejects(memory.store.save(draft(), id), /已删除/);
  await memory.store.refresh();
  assert.equal(memory.store.getSnapshot().tasks.length, 0);
  assert.ok(notices > 4); unsubscribe();
});

test('原子竞争重试有上限；磁盘失败保持原数据与错误', async () => {
  const memory = memoryStore(); memory.conflict(2);
  await memory.store.save(draft()); assert.equal(memory.writes(), 3);
  const saved = memory.raw(); memory.fail(true);
  await assert.rejects(memory.store.pause(memory.store.getSnapshot().tasks[0].id), /disk full/);
  assert.equal(memory.raw(), saved); assert.ok(memory.store.getSnapshot().error);
  memory.fail(false); memory.conflict(5);
  await assert.rejects(memory.store.pause(memory.store.getSnapshot().tasks[0].id), /同时修改/);
  memory.setRaw('{'); await memory.store.refresh();
  assert.equal(memory.raw(), '{'); assert.ok(memory.store.getSnapshot().error);
});

test('单次调度、原子领取和并发点击不重复调用模型', async () => {
  let finish!: (result: ScheduledExecutionResult) => void;
  const state = await harness(() => new Promise(resolve => { finish = resolve; }));
  state.clock(now + 60_000);
  await Promise.all([state.scheduler.tick(), state.scheduler.tick()]);
  assert.equal(state.calls(), 1);
  await assert.rejects(state.scheduler.runNow('task-1'), /等待/);
  await assert.rejects(state.store.remove('task-1'), /先停止/);
  await assert.rejects(state.store.save(draft(), 'task-1'), /先停止/);
  await state.store.refresh();
  finish({ success: true, summary: '合成结果' }); await settled(state.store);
  assert.equal(state.store.getSnapshot().runs[0].status, 'succeeded');
  await state.scheduler.tick(); assert.equal(state.calls(), 1);
});

test('后台不抢当前对话；忙碌或睡眠错过超过一分钟就跳过', async () => {
  const state = await harness(); state.busy(true); state.clock(now + 60_001);
  await state.scheduler.tick(); assert.equal(state.calls(), 0);
  state.clock(now + 120_001); await state.scheduler.tick();
  assert.equal(state.store.getSnapshot().runs[0].status, 'skipped');
  state.busy(false); await state.scheduler.tick(); assert.equal(state.calls(), 0);
});

test('时区改变暂停，重启漏跑不补发，遗留运行不自动重试', async () => {
  const state = await harness(); state.zone('fixture/new-zone'); state.clock(now + 60_000);
  await state.scheduler.tick(); assert.equal(state.calls(), 0);
  assert.equal(state.store.getSnapshot().tasks[0].enabled, false);
  const memory = memoryStore({ ...emptyScheduledTaskData(), tasks: [task({ nextRunAt: now - 1 })] });
  await memory.store.recover(now);
  assert.equal(memory.store.getSnapshot().runs[0].status, 'skipped');
  await memory.store.change(data => { data.runs.unshift({ id: 'old-run', taskId: 'task-1', taskName: '旧任务',
    scheduledAt: now, startedAt: now, status: 'running', summary: '' }); });
  await memory.store.recover(now + 1);
  assert.equal(memory.store.getSnapshot().runs[0].status, 'interrupted');
  assert.equal(memory.store.getSnapshot().tasks[0].enabled, false);
});

test('手动运行不改变定时规则；失败、取消和停止未确认均保存真实状态', async () => {
  for (const stopUnconfirmed of [false, true]) {
    const state = await harness(async () => ({ success: false, summary: '失败', stopUnconfirmed }));
    const originalNext = state.store.getSnapshot().tasks[0].nextRunAt;
    await state.scheduler.runNow('task-1'); await settled(state.store);
    assert.equal(state.store.getSnapshot().runs[0].status, 'failed');
    assert.equal(state.store.getSnapshot().tasks[0].nextRunAt, originalNext);
    assert.equal(state.store.getSnapshot().tasks[0].enabled, false);
  }
  const stopped = await harness(signal => new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false, summary: '停止' }))));
  await stopped.scheduler.runNow('task-1'); stopped.scheduler.stop('missing'); stopped.scheduler.stop('task-1');
  await settled(stopped.store); assert.equal(stopped.store.getSnapshot().runs[0].status, 'cancelled');
  const thrown = await harness(async () => { throw new Error('fixture failure'); });
  await thrown.scheduler.runNow('task-1'); await settled(thrown.store);
  assert.equal(thrown.store.getSnapshot().runs[0].status, 'failed');
});

test('记录有界且声明省略；单次计划到点后自动停用', async () => {
  const data = emptyScheduledTaskData();
  for (let index = 0; index < MAX_SCHEDULED_RUNS + 3; index++) {
    appendScheduledRun(data, { id: 'run-' + index, taskId: 'task-1', taskName: 'fixture', scheduledAt: now,
      startedAt: now, finishedAt: now, status: 'skipped', summary: 'fixture' });
  }
  assert.equal(data.runs.length, MAX_SCHEDULED_RUNS); assert.equal(data.omittedRuns, 3);
  assert.equal(parseScheduledTaskData(JSON.stringify(data)).runs[0].id, 'run-102');
  const state = await harness();
  await state.store.change(value => { value.tasks[0].schedule = { kind: 'once', at: now + 60_000 }; });
  state.clock(now + 60_000); await state.scheduler.tick(); await settled(state.store);
  assert.equal(state.store.getSnapshot().tasks[0].nextRunAt, null);
  assert.equal(state.store.getSnapshot().tasks[0].enabled, false);
});

test('最长时间停止、落盘失败暂停与重新读取恢复', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const state = await harness(signal => new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false, summary: 'fixture timeout' }))));
  await state.scheduler.runNow('task-1');
  context.mock.timers.tick(10 * 60_000);
  await settled(state.store);
  assert.equal(state.store.getSnapshot().runs[0].status, 'failed');
  assert.match(state.store.getSnapshot().runs[0].summary, /超过/);
  context.mock.timers.reset();
  let finish!: (result: ScheduledExecutionResult) => void;
  const broken = await harness(() => new Promise(resolve => { finish = resolve; }));
  await broken.scheduler.runNow('task-1');
  await broken.scheduler.retry();
  assert.equal(broken.store.getSnapshot().runs[0].status, 'running');
  broken.fail(true); finish({ success: true, summary: 'fixture' });
  for (let attempt = 0; attempt < 10; attempt++) { await new Promise(resolve => setImmediate(resolve)); }
  assert.ok(broken.store.getSnapshot().error);
  broken.fail(false); await broken.scheduler.retry();
  assert.equal(broken.store.getSnapshot().runs[0].status, 'interrupted');
  assert.equal(broken.store.getSnapshot().tasks[0].enabled, false);
});

test('初始未就绪、任务删除与暂停不触发；列表限额且不裁掉运行登记', async () => {
  const memory = memoryStore();
  const scheduler = new ScheduledTaskScheduler(memory.store, { execute: async () => { throw new Error('不应执行'); }, busy: () => false });
  await scheduler.tick(); await assert.rejects(scheduler.runNow('missing'), /尚未就绪/);
  await scheduler.initialize(); await scheduler.runNow('missing');
  const data = { ...emptyScheduledTaskData(), tasks: Array.from({ length: 50 }, (_, index) => task({ id: 'task-' + index })) };
  const full = memoryStore(data); await assert.rejects(full.store.save(draft()), /50/);
  appendScheduledRun(data, { id: 'active', taskId: 'task-1', taskName: 'fixture', scheduledAt: now,
    startedAt: now, status: 'running', summary: 'fixture' });
  for (let index = 0; index < 110; index++) {
    appendScheduledRun(data, { id: 'old-' + index, taskId: 'task-2', taskName: 'fixture', scheduledAt: now,
      startedAt: now, status: 'skipped', summary: 'fixture' });
  }
  assert.equal(data.runs.length, 100); assert.ok(data.runs.some(run => run.id === 'active'));
});
