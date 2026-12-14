import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExternalOperationJournal } from '../api/externalOperations';
import { needsContextCompaction } from '../api/agentContextWindow';
import { mandatoryApprovalIdentity, mandatoryApprovalStillValid } from '../api/agentCommandPolicy';
import { getStopUnconfirmed, markStopUnconfirmed } from '../api/executionFailure';

function fixture() {
  const disk = new Map<string, string>();
  const store = {
    async read(key: string) { return disk.get(key) ?? null; },
    async exchange(key: string, before: string | null, after: string) {
      if ((disk.get(key) ?? null) !== before) return { swapped: false };
      disk.set(key, after); return { swapped: true };
    },
  };
  return { disk, store, journal: new ExternalOperationJournal('session', 'D:/fixture', store) };
}
const call = { name: 'mcp_call_tool', arguments: { server_id: 'deploy', tool_name: 'publish', arguments: { secret: 'must-not-persist' } } };
const push = { name: 'git_push', arguments: { repo_path: 'D:/fixture' } };
const target = { repository: 'a'.repeat(64), repoPath: 'D:/fixture', remote: 'origin', remoteDigest: 'b'.repeat(64),
  ref: 'refs/heads/main', commit: 'c'.repeat(40) };

test('相同工具的其他参数、命令和仓库不能签收原操作', async () => {
  for (const [original, changed] of [
    [call, { ...call, arguments: { ...call.arguments, arguments: { secret: 'changed' } } }],
    [{ name: 'exec_command', arguments: { cmd: 'npm', args: ['test'] } }, { name: 'exec_command', arguments: { cmd: 'npm', args: ['run', 'build'] } }],
    [push, { ...push, arguments: { repo_path: 'D:/fixture/other' } }],
  ] as const) {
    const { journal } = fixture();
    const id = await journal.begin(original, original === push ? target : undefined);
    await assert.rejects(journal.settle(id, changed, { success: true }), /身份/);
    assert.equal((await journal.pending())[0].state, 'started');
    await journal.settle(id, original, { success: true });
  }
});

test('未知工具、越界的预备身份与错配证据不能污染持久日志', async () => {
  const { journal, disk } = fixture();
  await assert.rejects(journal.begin({ name: 'read_file', arguments: {} }));
  await assert.rejects(journal.begin(call, undefined, undefined, undefined, crypto.randomUUID()));
  assert.equal(disk.size, 0);
  await journal.begin(call);
  const stored = JSON.parse(disk.get(journal.key)!);
  stored.entries[0].remoteRef = target;
  disk.set(journal.key, JSON.stringify(stored));
  await assert.rejects(journal.pending(), /身份/);
});

test('并发恢复只查询一次同一快照，旧游标不能写入确认', async () => {
  const { journal, store } = fixture();
  const other = new ExternalOperationJournal('session', 'D:/fixture', store);
  await journal.begin(push, target);
  let queries = 0;
  const inspect = async () => { queries++; return false; };
  await Promise.all([journal.reconcile(inspect), other.reconcile(inspect)]);
  assert.equal(queries, 1);
  await journal.reconcile(async () => {
    await other.reconcile(inspect);
    return true;
  });
  assert.equal((await journal.pending()).length, 1);
});

test('并发结束的操作不占恢复预算，下一项仍可查询', async () => {
  const { journal, store } = fixture();
  const id = await journal.begin(push, target);
  const next = { ...target, commit: 'd'.repeat(40) };
  await journal.begin(push, next);
  const read = store.read;
  store.read = async key => {
    store.read = read;
    const snapshot = await read(key);
    await journal.settle(id, push, { success: true });
    return snapshot;
  };
  const observed: string[] = [];
  await journal.reconcile(async proof => { observed.push(proof.commit); return true; }, { maximumQueries: 1 });
  assert.deepEqual(observed, [next.commit]);
  assert.deepEqual(await journal.pending(), []);
});

test('写回确认时遇到 CAS 冲突并取消，不能重试写入成功', async () => {
  const { journal, store } = fixture();
  const stop = new AbortController();
  await journal.begin(push, target);
  await assert.rejects(journal.reconcile(async () => {
    const exchange = store.exchange;
    store.exchange = async () => {
      store.exchange = exchange;
      stop.abort();
      return { swapped: false };
    };
    return true;
  }, { signal: stop.signal }), { name: 'AbortError' });
  assert.equal((await journal.pending()).length, 1);
});

test('读取日志跨过查询截止时间时保留待核对状态', async () => {
  const { journal, store } = fixture();
  await journal.begin(push, target);
  let inspected = false;
  await journal.reconcile(async (_proof, signal) => {
    inspected = true;
    const read = store.read;
    store.read = async key => {
      store.read = read;
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return read(key);
    };
    return true;
  }, { maximumMs: 100 });
  assert(inspected);
  assert.equal((await journal.pending()).length, 1);
});

test('写前落盘，重建对象保留未知状态，重复调用不能重放，参数不落盘', async () => {
  const { journal, store, disk } = fixture();
  const id = await journal.begin(call);
  const restarted = new ExternalOperationJournal('session', 'd:/FIXTURE/', store);
  assert.equal((await restarted.pending())[0].id, id);
  await assert.rejects(restarted.begin(call), /OPERATION_OUTCOME_UNKNOWN/);
  await assert.rejects(restarted.begin({ ...call, arguments: { ...call.arguments, timeout_secs: 999, irrelevant: true } }), /OPERATION_OUTCOME_UNKNOWN/,
    '修改没有传给实际工具的附加字段不能绕过重复执行拦截');
  assert(![...disk.values()].join('').includes('must-not-persist'));
  await restarted.settle(id, call, { success: false, outcomeUnknown: true });
  assert.equal((await journal.pending())[0].state, 'unknown');
  assert.equal((await new ExternalOperationJournal('other', 'D:/fixture', store).pending()).length, 0);
  assert.equal((await new ExternalOperationJournal('session', 'D:/other', store).pending()).length, 0);
});

test('CAS 并发只能开始一次，同一回执幂等且不接受迟到覆盖', async () => {
  const { journal, store } = fixture();
  const other = new ExternalOperationJournal('session', 'D:/fixture', store);
  const attempts = await Promise.allSettled([journal.begin(call), other.begin(call)]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  const id = (await journal.pending())[0].id;
  await journal.settle(id, call, { success: true });
  await other.settle(id, call, { success: true });
  await assert.rejects(journal.settle(id, call), /不能被旧回执覆盖/);
  assert.deepEqual(await journal.pending(), []);
});

test('超时后旧执行方返回成功或失败都不能解除未知，只有只读核对能确认', async () => {
  const { journal, store, disk } = fixture();
  const id = await journal.begin(push, target);
  await journal.settle(id, push, { success: false, outcomeUnknown: true });
  const before = disk.get(journal.key);
  const restarted = new ExternalOperationJournal('session', 'D:/fixture', store);
  for (const success of [true, false]) {
    await assert.rejects(journal.settle(id, push, { success }), /核对/);
    await assert.rejects(restarted.begin(push, target), /OPERATION_OUTCOME_UNKNOWN/);
    assert.equal(disk.get(journal.key), before);
  }
  await restarted.reconcile(async evidence => evidence.commit === target.commit);
  assert.deepEqual(await journal.pending(), []);
});

test('外部操作刚发出时，第二个窗口只凭持久化身份不能冒领回执', async () => {
  const { journal, store } = fixture();
  const id = await journal.begin(push, target);
  const other = new ExternalOperationJournal('session', 'D:/fixture', store);
  for (const result of [{ success: true }, { success: false, commandNotStarted: true }, { success: false }]) {
    await assert.rejects(other.settle(id, push, result), /执行方/);
  }
  assert.equal((await other.pending())[0].state, 'started');
  await journal.settle(id, push, { success: true });
  await other.settle(id, push, { success: true });
  assert.deepEqual(await other.pending(), []);
});

test('工作树接手检查发送与检查点之间的中断，缺失的原始回执保持未知', async () => {
  const { journal, store, disk } = fixture();
  const next = new ExternalOperationJournal('session', 'D:/second-tree', store);
  const id = await journal.begin(push, target);
  const beforeSnapshot = { operationJournalKey: journal.key };
  const afterSnapshot = { ...beforeSnapshot, operationReceipts: [id] };
  await assert.rejects(next.pending(beforeSnapshot), /OPERATION_OUTCOME_UNKNOWN/);
  await assert.rejects(next.pending(afterSnapshot), /原工作区/);
  await assert.rejects(next.pending({ operationReceipts: [id] }), /原工作区/);
  assert.equal((await journal.pending(afterSnapshot)).length, 1);
  await journal.reconcile(async () => true);
  assert.deepEqual(await next.pending(beforeSnapshot), []);
  assert.equal(disk.has(next.key), false);
  disk.delete(journal.key);
  await assert.rejects(journal.pending(afterSnapshot), /回执缺失/);
});

test('新执行方没有只读查询能力也收回旧签收权，不重放或覆盖已经完成的操作', async () => {
  const { journal, store, disk } = fixture();
  const id = await journal.begin(call);
  const finished = await journal.begin(push, target);
  const next = new ExternalOperationJournal('session', 'D:/fixture', store);
  const pending = await next.pending();
  await journal.settle(finished, push, { success: true });
  await next.takeOver(pending);
  const before = disk.get(journal.key);
  await next.takeOver(pending);
  assert.equal(disk.get(journal.key), before);
  await assert.rejects(journal.settle(id, call, { success: true }), /核对/);
  await assert.rejects(next.begin(call), /OPERATION_OUTCOME_UNKNOWN/);
  assert.deepEqual((await next.pending()).map(entry => [entry.id, entry.state]), [[id, 'unknown']]);
});

test('两窗口交接后，即使只读核对没有找到结果，旧窗口也不能再签收', async () => {
  const { journal, store } = fixture();
  const id = await journal.begin(push, target);
  const other = new ExternalOperationJournal('session', 'D:/fixture', store);
  await other.reconcile(async () => {
    await assert.rejects(journal.settle(id, push, { success: true }), /核对/);
    return false;
  });
  await assert.rejects(journal.settle(id, push, { success: true }), /核对/);
  assert.equal((await other.pending()).length, 1);
  await other.reconcile(async () => true);
  assert.deepEqual(await other.pending(), []);
});

test('签收时遇到其他窗口抢先核对，CAS 重试不得覆盖已接手的记录', async () => {
  const { journal, store } = fixture();
  const id = await journal.begin(push, target);
  const other = new ExternalOperationJournal('session', 'D:/fixture', store);
  const exchange = store.exchange;
  store.exchange = async (...args) => {
    store.exchange = exchange;
    await other.reconcile(async () => false);
    return exchange(...args);
  };
  await assert.rejects(journal.settle(id, push, { success: true }), /核对/);
  await assert.rejects(other.begin(push, target), /OPERATION_OUTCOME_UNKNOWN/);
  await other.reconcile(async () => true);
  assert.deepEqual(await journal.pending(), []);
});

test('相同回执不会改变持久日志的序号或时间', async () => {
  for (const result of [{ success: true }, { success: false, outcomeUnknown: true }]) {
    const { journal, disk } = fixture();
    const id = await journal.begin(call);
    await journal.settle(id, call, result);
    const before = disk.get(journal.key);
    await journal.settle(id, call, result);
    assert.equal(disk.get(journal.key), before);
  }
});

test('损坏和持久化失败不能静默创建空日志', async () => {
  const { journal, disk } = fixture();
  disk.set(journal.key, '{invalid');
  await assert.rejects(journal.begin(call));
  const broken = new ExternalOperationJournal('s', 'D:/fixture', {
    async read() { throw new Error('disk unavailable'); }, async exchange() { throw new Error('unexpected'); },
  });
  await assert.rejects(broken.begin(call), /disk unavailable/);
});

test('只有可信远端核验才能解除未知，错误或不匹配不能解除', async () => {
  const { journal } = fixture();
  const push = { name: 'git_push', arguments: {} };
  const proof = { repository: 'a'.repeat(64), repoPath: 'D:/fixture', remote: 'origin', remoteDigest: 'b'.repeat(64),
    ref: 'refs/heads/main', commit: 'c'.repeat(40) };
  await journal.begin(push, proof);
  await journal.reconcile(async () => false);
  assert.equal((await journal.pending()).length, 1);
  await assert.rejects(journal.reconcile(async () => { throw new Error('network'); }), /network/);
  assert.equal((await journal.pending()).length, 1);
  await journal.reconcile(async entry => { assert.deepEqual(entry, proof); return true; });
  assert.equal((await journal.pending()).length, 0);
});

test('恢复查询有总次数与时间上限，未查询项目不会饿死，停止未确认不得吞掉', async () => {
  const { journal } = fixture();
  for (let index = 1; index <= 6; index++) await journal.begin({ name: 'git_push', arguments: {} }, {
    repository: 'a'.repeat(64), repoPath: 'D:/fixture', remote: 'origin', remoteDigest: 'b'.repeat(64),
    ref: 'refs/heads/main', commit: String(index).repeat(40),
  });
  const queried: string[] = [];
  await journal.reconcile(async evidence => { queried.push(evidence.commit); return false; });
  assert.equal(queried.length, 4);
  await journal.reconcile(async evidence => { queried.push(evidence.commit); return false; }, { maximumQueries: 2 });
  assert.equal(new Set(queried).size, 6);
  let cancelled = false;
  await journal.reconcile(async (_evidence, signal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => { cancelled = true; resolve(); }, { once: true }));
    throw signal.reason;
  }, { maximumMs: 5 });
  assert(cancelled); assert.equal((await journal.pending()).length, 6);
  const uncertain = markStopUnconfirmed(new Error('query not stopped'), { kind: 'git_stop_unconfirmed',
    operation: 'ls-remote', cleanup_timeout_ms: 1, process_exited: false, stdout_eof: false,
    stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' });
  await assert.rejects(journal.reconcile(async () => { throw uncertain; }), error => !!getStopUnconfirmed(error));
});

test('70% 自动压缩阈值独立于硬上限且拒绝无效预算', () => {
  assert.equal(needsContextCompaction(699, 1000), false);
  assert.equal(needsContextCompaction(700, 1000), true);
  assert.equal(needsContextCompaction(800, 1000), true);
  assert.equal(needsContextCompaction(1, 0), false);
  assert.equal(needsContextCompaction(Infinity, 1000), false);
});

test('危险操作批准不能被 Hook 改参复用，Code Mode 也须保留同一强制审批合同', () => {
  const original = { name: 'exec_command', arguments: { cmd: 'git', args: ['push'], cwd: 'D:/one' } };
  const approved = mandatoryApprovalIdentity(original);
  assert.equal(mandatoryApprovalStillValid(original, approved, true), true);
  assert.equal(mandatoryApprovalStillValid({ ...original, arguments: { ...original.arguments, cwd: 'D:/other' } }, approved, true), false);
  assert.equal(mandatoryApprovalStillValid({ name: 'exec_command', arguments: { cmd: 'python', args: ['changed.py'] } }, approved, true), false);
  assert.equal(mandatoryApprovalStillValid(original), false);
  assert.equal(mandatoryApprovalStillValid({ name: 'exec_command', arguments: { cmd: 'git', args: ['status'] } }), true);
});
