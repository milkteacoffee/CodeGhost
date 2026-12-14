import assert from 'node:assert/strict';
import { SubAgentScheduler } from '../src/api/subAgents.ts';
import { createSubAgentOutcomes } from '../src/api/subAgentOutcomes.ts';

// 保持事件循环存活并给出可解释失败，避免 unresolved Promise 让脚本静默退出。
const deadline = setTimeout(() => { throw new Error('子 Agent 调度回归超过 15 秒：检查未释放的执行器或未启动的排队任务'); }, 15000);
const events = [];
const fakeResult = { text: '', thinking: '', providerId: 'test', model: 'test', usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
const scheduler = new SubAgentScheduler({ maxParallelRuns: 2, onTaskUpdate: task => events.push(`${task.id}:${task.status}`), executor: async (_instruction, _options) => fakeResult });
scheduler.addTasks([
  { id: 'research', title: '调研', instruction: 'research', workspacePath: 'D:/repo/a' },
  { id: 'build', title: '构建', instruction: 'build', workspacePath: 'D:/repo/b', dependsOn: ['research'] },
  { id: 'review', title: '审查', instruction: 'review', workspacePath: 'D:/repo/c', dependsOn: ['build'] },
]);
const result = await scheduler.run(async task => ({ providerId: 'test', model: 'test', workspacePath: task.workspacePath, mode: 'fullauto' }));
assert.deepEqual(result.map(task => task.status), ['completed', 'completed', 'completed']);
assert.ok(events.includes('research:running'));
assert.ok(events.includes('review:completed'));
console.log('✓ 子 Agent 依赖串行与生命周期通过');

const blocked = new SubAgentScheduler({ executor: async (instruction, _options) => {
  if (instruction === 'bad') throw new Error('模拟失败');
  return fakeResult;
} });
blocked.addTasks([
  { id: 'bad', title: '失败', instruction: 'bad', workspacePath: 'D:/repo/a' },
  { id: 'after', title: '后续', instruction: 'after', workspacePath: 'D:/repo/b', dependsOn: ['bad'] },
]);
const blockedResult = await blocked.run(async task => ({ providerId: 'test', model: 'test', workspacePath: task.workspacePath, mode: 'fullauto' }));
assert.equal(blockedResult.find(task => task.id === 'bad')?.status, 'failed');
assert.equal(blockedResult.find(task => task.id === 'after')?.status, 'blocked');
console.log('✓ 子 Agent 失败级联阻断通过');

const task = (id, workspacePath = `D:/repo/${id}`, dependsOn = [], paths) => ({ id, title: id, instruction: id, workspacePath, dependsOn, ...(paths ? { paths } : {}) });
const factory = async () => ({ providerId: 'test', model: 'test', allowedTools: ['read_file'], maxIterations: 2, mode: 'autoedit' });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
// 不允许测试脚本意外访问外部网络。
globalThis.fetch = () => { throw new Error('离线调度测试禁止联网'); };

for (const patch of [{ toolCalls: 0, successfulToolCalls: 0 }, { successfulToolCalls: 0 }, { successfulToolCalls: undefined }, { budgetExhausted: true }, { planningFailed: true }, { stalled: true }, { planIncomplete: true }, { planRejected: true }, { rejectedCalls: 1 }, { verification: { status: 'failed' } }, { verification: { status: 'not-run' } }, { mutated: true }]) {
  const s = new SubAgentScheduler({ executor: async () => ({ ...fakeResult, ...patch }) });
  s.addTasks([task('leaf', undefined, ['middle']), task('middle', undefined, ['root']), task('root')]);
  const r = await s.run(factory);
  assert.deepEqual(r.map(x => x.status), ['blocked', 'blocked', 'failed']);
}
console.log('PASS 完成判定12种失败与逆序多层阻断');

const outcomeGuard = createSubAgentOutcomes();
const outcomeTask = (patch = {}) => ({ id: 'evidence', title: '证据', instruction: 'evidence', workspacePath: 'D:/repo/evidence', status: 'completed', ...patch });
outcomeGuard.observe([outcomeTask({ result: { ...fakeResult, text: '口头完成', toolCalls: 0 } })]);
assert.equal(outcomeGuard.incomplete(), true, '首次无工具调用的口头完成必须进入未完成账本');
outcomeGuard.observe([outcomeTask({ status: 'failed', error: '执行失败', result: { ...fakeResult, toolCalls: 1 } })]);
assert.equal(outcomeGuard.incomplete(), true, '失败子任务不得清除未完成账本');
outcomeGuard.observe([outcomeTask({ result: { ...fakeResult, text: '已执行并验证', toolCalls: 1, mutated: true, verification: { status: 'passed' } } })]);
assert.equal(outcomeGuard.incomplete(), false, '具备工具调用和通过验证的完成结果才能收敛');
for (const patch of [
  { result: undefined },
  { result: { ...fakeResult, successfulToolCalls: 0 } },
  { result: { ...fakeResult, commandIncomplete: true } },
  { result: { ...fakeResult, editIncomplete: true } },
  { result: { ...fakeResult, mutated: true } },
  { result: { ...fakeResult, verification: { status: 'failed' } } },
  ...['failed', 'cancelled', 'blocked', 'conflict'].map(status => ({ status, result: fakeResult })),
]) {
  const firstObservation = createSubAgentOutcomes();
  firstObservation.observe([outcomeTask(patch)]);
  assert.equal(firstObservation.incomplete(), true, '首次不可靠结果必须保留未完成');
  firstObservation.observe([outcomeTask({ result: fakeResult })]);
  assert.equal(firstObservation.incomplete(), false, '同规格可靠结果可以关闭旧失败');
}
console.log('PASS 子 Agent 首次完成证据账本与合法收敛');

for (const limit of [0, -1, 13, 1.2, NaN, Infinity]) assert.throws(() => new SubAgentScheduler({ maxParallelRuns: limit }));
const atomic = new SubAgentScheduler();
atomic.addTasks([task('existing')]);
for (const batch of [[task('x', undefined, ['missing'])], [task('a', undefined, ['b']), task('b', undefined, ['a'])], [task('x'), task('x')], [task('relative', 'relative/path')]]) {
  assert.throws(() => atomic.addTasks(batch));
  assert.equal(atomic.listTasks().length, 1);
}
console.log('PASS 非法配置与任务图原子提交');

const gates = { a: deferred(), b: deferred(), c: deferred() };
const firstTwo = deferred(); const third = deferred(); const starts = [];
const parallel = new SubAgentScheduler({ maxParallelRuns: 2, executor: async (instruction, options) => {
  starts.push(instruction);
  assert.deepEqual(options.allowedTools, ['read_file']);
  assert.equal(options.maxIterations, 2);
  if (starts.length === 2) firstTwo.resolve();
  if (instruction === 'c') third.resolve();
  await gates[instruction].promise;
  return { ...fakeResult, text: instruction };
} });
parallel.addTasks([task('a'), task('b'), task('c')]);
const p = parallel.run(factory);
assert.equal(parallel.run(factory), p, '重复启动必须返回同一Promise');
await firstTwo.promise;
assert.deepEqual(starts, ['a', 'b']);
gates.a.resolve(); await third.promise;
assert.deepEqual(starts, ['a', 'b', 'c']);
gates.b.resolve(); gates.c.resolve();
assert.ok((await p).every(x => x.status === 'completed'));
console.log('PASS 真实Promise重叠、并发上限、重复启动幂等和权限透传');

const serialGate = deferred(); const serialStarted = deferred(); const serialStarts = [];
const serial = new SubAgentScheduler({ executor: async instruction => {
  serialStarts.push(instruction); if (instruction === 'first') { serialStarted.resolve(); await serialGate.promise; }
  return fakeResult;
} });
// 两个任务都在声明改同一目录下的文件，必须串行（大小写与分隔符归一化后仍判为冲突）。
serial.addTasks([task('first', 'D:/repo/shared/', [], ['src/app.ts']), task('second', 'd:\\repo\\shared', [], ['SRC\\App.ts'])]);
const serialRun = serial.run(factory); await serialStarted.promise;
assert.deepEqual(serialStarts, ['first']); serialGate.resolve(); await serialRun;
assert.deepEqual(serialStarts, ['first', 'second']);
console.log('PASS 写子任务目标文件重叠串行（大小写与分隔符归一化）');

// 独立Worktree也必须串行重叠文件，否则两个旧基线patch会在回带时冲突。
const isolatedGate = deferred(); const isolatedStarted = deferred(); const isolatedStarts = [];
let mergedRevision = 0;
const isolatedOverlap = new SubAgentScheduler({ isolatedWrites: true, maxParallelRuns: 3, executor: async instruction => {
  isolatedStarts.push(instruction);
  if (instruction === 'producer') {
    isolatedStarted.resolve(); await isolatedGate.promise; mergedRevision = 1;
  } else assert.equal(mergedRevision, 1, '重叠写任务必须在前一任务回带后才建立候选');
  return fakeResult;
} });
isolatedOverlap.addTasks([task('producer', 'D:/repo/shared', [], ['src/app.ts']),
  task('consumer', 'd:\\repo\\shared', [], ['SRC\\App.ts'])]);
const isolatedOverlapRun = isolatedOverlap.run(factory);
await isolatedStarted.promise;
assert.deepEqual(isolatedStarts, ['producer']);
isolatedGate.resolve();
assert.ok((await isolatedOverlapRun).every(item => item.status === 'completed'));
assert.deepEqual(isolatedStarts, ['producer', 'consumer']);
console.log('PASS 隔离写重叠排队并使用前序回带版本');

// 写不同文件的子任务可并行，但仍受 maxWriteParallelRuns 约束。
const disjointStarts = []; const disjointGate = deferred();
const disjoint = new SubAgentScheduler({ maxWriteParallelRuns: 2, executor: async instruction => {
  disjointStarts.push(instruction); await disjointGate.promise; return fakeResult;
} });
disjoint.addTasks([task('w1', 'D:/repo/shared/', [], ['src/a.ts']), task('w2', 'D:/repo/shared/', [], ['src/b.ts'])]);
const disjointRun = disjoint.run(factory);
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(disjointStarts, ['w1', 'w2'], '写不同文件应并行');
disjointGate.resolve(); await disjointRun;
console.log('PASS 写不同文件可并行');

// 写并发上限生效：上限为 1 时第二个写任务必须等待。
const cappedStarts = []; const cappedGate = deferred();
const capped = new SubAgentScheduler({ maxWriteParallelRuns: 1, executor: async instruction => {
  cappedStarts.push(instruction); await cappedGate.promise; return fakeResult;
} });
capped.addTasks([task('c1', 'D:/repo/shared/', [], ['src/a.ts']), task('c2', 'D:/repo/shared/', [], ['src/b.ts'])]);
const cappedRun = capped.run(factory);
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(cappedStarts, ['c1'], '写并发上限为 1 时不能同时启动');
cappedGate.resolve(); await cappedRun;
console.log('PASS 写并发上限生效');

// 只读任务（未声明 paths）共享工作区，不受写互斥影响。
const readStarts = []; const readGate = deferred();
const reads = new SubAgentScheduler({ maxParallelRuns: 3, executor: async instruction => {
  readStarts.push(instruction); await readGate.promise; return fakeResult;
} });
reads.addTasks([task('r1', 'D:/repo/shared/'), task('r2', 'D:/repo/shared/')]);
const readsRun = reads.run(factory);
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(readStarts, ['r1', 'r2'], '只读任务应共享工作区并行');
readGate.resolve(); await readsRun;
console.log('PASS 只读任务共享工作区并行');

// 单个显式声明路径的写任务可正常启动；paths 缺省只表示只读。
const exclusiveStarts = []; const exclusiveGate = deferred();
const exclusive = new SubAgentScheduler({ executor: async instruction => {
  exclusiveStarts.push(instruction); await exclusiveGate.promise; return fakeResult;
} });
exclusive.addTasks([task('e1', 'D:/repo/shared/', [], ['src/a.ts'])]);
const exclusiveRun = exclusive.run(factory);
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(exclusiveStarts, ['e1']);
exclusiveGate.resolve(); await exclusiveRun;
console.log('PASS 单写任务正常启动');

const cancelStarted = deferred(); const cancelGate = deferred(); const cancelStarts = [];
const cancelled = new SubAgentScheduler({ maxParallelRuns: 1, executor: async instruction => {
  cancelStarts.push(instruction); cancelStarted.resolve(); await cancelGate.promise; return fakeResult;
} });
cancelled.addTasks([task('one'), task('two')]);
const cancelRun = cancelled.run(factory); await cancelStarted.promise;
cancelled.cancelAll(); cancelGate.resolve();
assert.deepEqual((await cancelRun).map(x => x.status), ['cancelled', 'cancelled']);
assert.deepEqual(cancelStarts, ['one']);
console.log('PASS 取消全部不启动排队任务，晚到成功不能覆盖取消');

const parent = new AbortController(); parent.abort();
const parentCancelled = new SubAgentScheduler({ executor: async () => { throw new Error('不应执行'); } });
parentCancelled.addTasks([task('one')]);
assert.equal((await parentCancelled.run(factory, parent.signal))[0].status, 'cancelled');
const cancelledQueued = new SubAgentScheduler(); cancelledQueued.addTasks([task('one'), task('two', undefined, ['one'])]);
assert.ok(cancelledQueued.cancel('one'));
assert.deepEqual(cancelledQueued.listTasks().map(x => x.status), ['cancelled', 'blocked']);
console.log('PASS 父级取消和排队单任务取消');

const upstream = new AbortController(); upstream.abort();
const upstreamScheduler = new SubAgentScheduler({ executor: async () => { throw new Error('不应执行'); } });
upstreamScheduler.addTasks([task('one')]);
assert.equal((await upstreamScheduler.run(async () => ({ ...await factory(), signal: upstream.signal })))[0].status, 'cancelled');
const handoff = new SubAgentScheduler({ onTaskUpdate: () => { throw new Error('视图已卸载'); }, executor: async instruction => {
  if (instruction.startsWith('consumer')) assert.ok(instruction.includes('dependency-evidence'));
  return { ...fakeResult, text: 'dependency-evidence' };
} });
handoff.addTasks([task('producer'), task('consumer', undefined, ['producer'])]);
assert.ok((await handoff.run(factory)).every(x => x.status === 'completed'));
console.log('PASS 工厂取消信号、异步配置、依赖结果交接及观察器异常隔离');

// 本矩阵只证明生产调度器，不冒充原生 Worktree 创建/验证/事务回带验收。
for (const isolatedWrites of [false, true]) {
  for (const [label, leftRoot, leftPath, rightRoot, rightPath, conflict] of [
    ['父目录先运行', 'D:/repo/shared', 'src', 'D:/repo/shared', 'src/app.ts', true],
    ['子文件先运行', 'D:/repo/shared', 'src/app.ts', 'D:/repo/shared', 'src', true],
    ['嵌套工作区', 'D:/repo/shared', 'packages/api/file.ts', 'D:/repo/shared/packages/api', 'file.ts', true],
    ['点段与大小写', 'D:/repo/shared/', 'src/old/../app.ts', 'd:\\repo\\shared', 'SRC\\App.ts', true],
    ['相似目录不是父子', 'D:/repo/shared', 'src', 'D:/repo/shared', 'src-other/app.ts', false],
    ['同工作区不同文件', 'D:/repo/shared', 'src/a.ts', 'D:/repo/shared', 'src/b.ts', false],
  ]) {
    const firstStarted = deferred(), otherStarted = deferred(), gate = deferred();
    const observed = []; let delivered = false;
    const s = new SubAgentScheduler({ isolatedWrites, maxParallelRuns: 2, maxWriteParallelRuns: 2,
      executor: async instruction => {
        observed.push(instruction);
        if (instruction === 'first') { firstStarted.resolve(); await gate.promise; delivered = true; }
        else { if (conflict) assert.equal(delivered, true, `${label}: 执行器尚未完成就释放了写槽位`); otherStarted.resolve(); }
        return fakeResult;
      } });
    s.addTasks([task('first', leftRoot, [], [leftPath]), task('other', rightRoot, [], [rightPath])]);
    const running = s.run(factory);
    await firstStarted.promise;
    try {
      if (conflict) {
        assert.deepEqual(observed, ['first'], label);
        assert.equal(s.listTasks().find(item => item.id === 'other').status, 'pending', label);
      } else { await otherStarted.promise; assert.deepEqual(observed, ['first', 'other'], label); }
    } finally { gate.resolve(); }
    assert.ok((await running).every(item => item.status === 'completed'), label);
    assert.deepEqual(observed, ['first', 'other'], label);
  }
}
console.log('PASS 隔离/非隔离父子路径、嵌套工作区与不同文件并行矩阵12组');
clearTimeout(deadline);
