import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { ContinuationCheckpoints, MAX_CONTINUATION_CHECKPOINT_HISTORY, resumeCheckpointSelection } from '../api/continuationCheckpoint';
import type { ContinuationState } from '../api/continuationState';
import { verificationDigest } from '../api/verificationIdentity';
import { reconcileContinuationVersion } from '../api/continuationVersion';

const state: ContinuationState = { version: 1, sessionId: 's', taskId: 'task', workspace: 'D:/fixture', edits: [], commands: [],
  operationReceipts: ['00000000-0000-4000-8000-000000000000'], unresolved: ['Authorization: Bearer fixture-sensitive-value'] };
function fixture() {
  const disk = new Map<string, string>();
  const store = { async read(key: string) { return disk.get(key) ?? null; },
    async exchange(key: string, before: string | null, after: string) {
      if ((disk.get(key) ?? null) !== before) return { swapped: false };
      disk.set(key, after); return { swapped: true };
    } };
  return { disk, store };
}

test('约定摘要经过检查点持久化与重建，约定变化后保留未知动作并要求复验', async () => {
  const { store, disk } = fixture();
  const codeVersion = { fingerprint: 'b'.repeat(64), files: 1, capturedAt: 50, scope: 'non-ignored-workspace' as const };
  const digest = verificationDigest('仅在本地确认的工程约定');
  const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', store);
  await checkpoints.open();
  checkpoints.enqueue({ ...state, projectFactDigest: digest, operationOutcomeUnknown: true,
    verification: { status: 'passed', codeVersion, attempts: 1, repairRounds: 0 } });
  await checkpoints.flush();
  assert.ok(![...disk.values()].join('').includes('仅在本地确认的工程约定'));
  const restored = new ContinuationCheckpoints('s', 'D:/fixture', store);
  await restored.open();
  const saved = restored.restored().state!;
  assert.equal(saved.projectFactDigest, digest);
  assert.equal(reconcileContinuationVersion(saved, codeVersion, digest).verification?.status, 'passed');
  const next = reconcileContinuationVersion(saved, codeVersion, verificationDigest('新约定'));
  assert.equal(next.verification?.status, 'not-run');
  assert.equal(next.operationOutcomeUnknown, true);
  assert.deepEqual(next.operationReceipts, state.operationReceipts);
});

test('检查点队列按顺序落盘后发布，重建对象保留未完成事实并去除凭据', async () => {
  const { disk, store } = fixture();
  const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', store); await checkpoints.open();
  const published: string[] = [];
  checkpoints.enqueue(state, false, () => published.push('first'));
  checkpoints.enqueue({ ...state, taskId: 'second' }, false, () => published.push('second'));
  assert.deepEqual(published, []);
  await checkpoints.flush(); assert.deepEqual(published, ['first', 'second']);
  const restored = new ContinuationCheckpoints('s', 'd:/FIXTURE/', store); await restored.open();
  assert.equal(restored.restored().state?.taskId, 'second');
  assert.deepEqual(restored.restored().state?.operationReceipts, state.operationReceipts);
  assert(![...disk.values()].join('').includes('fixture-sensitive-value'));
});

test('SQLite 两个进程读同一检查点后只有一个可发布，重启不显示冲突记录', async () => {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(parent, 'codeghost-sqlite-race-'));
  const worker = fileURLToPath(new URL('./checkpoint-sqlite.worker.mjs', import.meta.url));
  const run = async (phase: string, expected = '') => {
    const result = await promisify(execFile)(process.execPath,
      ['--import', 'tsx', worker, path.join(dir, 'trial.db'), phase, expected],
      { cwd: fileURLToPath(new URL('../../', import.meta.url)), windowsHide: true, timeout: 15000 });
    return result.stdout.trim();
  };
  try {
    await run('seed');
    const results = await Promise.allSettled([run('left'), run('right')]);
    const outcomes = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    assert.deepEqual([...outcomes].sort(), ['conflict', 'saved']);
    await run('verify', outcomes[0] === 'saved' ? 'left' : 'right');
  } finally {
    assert.equal(await realpath(dir), dir);
    assert.equal(path.dirname(dir), parent);
    assert.ok(path.basename(dir).startsWith('codeghost-sqlite-race-'));
    await rm(dir, { recursive: true });
  }
});

test('相同快照幂等，旧运行不能覆盖其他运行的新检查点', async () => {
  const { disk, store } = fixture();
  const one = new ContinuationCheckpoints('s', 'D:/fixture', store), two = new ContinuationCheckpoints('s', 'D:/fixture', store);
  await one.open(); await two.open(); one.enqueue(state); await one.flush();
  const before = disk.get(one.key); one.enqueue(state); await one.flush(); assert.equal(disk.get(one.key), before);
  two.enqueue({ ...state, taskId: 'stale-run' }); await assert.rejects(two.flush(), /CHECKPOINT_CONFLICT/);
  assert.equal(disk.get(one.key), before);
});

test('损坏摘要、项目绑定变化和存储失败保持阻断，不能回退为空状态', async () => {
  const { disk, store } = fixture();
  const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', store); await checkpoints.open();
  checkpoints.enqueue(state); await checkpoints.flush();
  const parsed = JSON.parse(disk.get(checkpoints.key)!); parsed.state.taskId = 'tampered';
  disk.set(checkpoints.key, JSON.stringify(parsed));
  await assert.rejects(new ContinuationCheckpoints('s', 'D:/fixture', store).open(), /损坏或绑定/);
  const failed = new ContinuationCheckpoints('s', 'D:/fixture', { async read() { return null; }, async exchange() { throw new Error('disk failure'); } });
  await failed.open(); let published = false; failed.enqueue(state, false, () => { published = true; });
  await assert.rejects(failed.flush(), /disk failure/); assert.equal(published, false);
});

test('历史选择按任务使用最新事实，不回退未知回执或重新打开已完成步骤', async () => {
  const { store } = fixture();
  const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', store); await checkpoints.open();
  checkpoints.enqueue({ ...state, unresolved: ['first'] }); await checkpoints.flush();
  const selected = checkpoints.history()[0];
  checkpoints.enqueue({ ...state, taskId: 'another-task', unresolved: ['different'] }); await checkpoints.flush();
  checkpoints.enqueue({ ...state, operationOutcomeUnknown: true, operationReceipts: ['latest-receipt'], unresolved: ['latest'] }); await checkpoints.flush();
  const reopened = new ContinuationCheckpoints('s', 'D:/fixture', store); await reopened.open();
  const result = await reopened.select(selected.id);
  assert.equal(result.selectedSequence, 1); assert.equal(result.factsSequence, 3);
  assert.equal(result.state.taskId, 'task'); assert.equal(result.state.operationOutcomeUnknown, true);
  assert.deepEqual(result.state.operationReceipts, ['latest-receipt']); assert.deepEqual(result.state.unresolved, ['latest']);
});

test('保留最近32个历史快照，在新head提交后才回收被移出的记录', async () => {
  const { disk, store } = fixture();
  const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', { ...store, async remove(key, expected) {
    assert.notEqual(disk.get(checkpoints.key), expected);
    if (disk.get(key) === expected) disk.delete(key);
  } }); await checkpoints.open();
  let first = '';
  for (let index = 0; index < MAX_CONTINUATION_CHECKPOINT_HISTORY + 3; index++) {
    checkpoints.enqueue({ ...state, unresolved: [String(index)] }); await checkpoints.flush();
    if (!index) first = checkpoints.history()[0].id;
  }
  assert.equal(checkpoints.history().length, 32); assert.equal(disk.size, 33);
  assert.equal(checkpoints.history()[0].sequence, 35);
  await assert.rejects(checkpoints.select(first), /CHECKPOINT_NOT_AVAILABLE/);
});

test('历史正文摘要或head索引被篡改时拒绝选择，原记录不被覆盖', async () => {
  const { disk, store } = fixture(); const checkpoints = new ContinuationCheckpoints('s', 'D:/fixture', store); await checkpoints.open();
  checkpoints.enqueue(state); await checkpoints.flush(); const first = checkpoints.history()[0];
  checkpoints.enqueue({ ...state, unresolved: ['next'] }); await checkpoints.flush();
  const key = checkpoints.key + '.history.' + first.id;
  const old = disk.get(key)!; disk.set(key, old.replace('"sequence":1', '"sequence":9'));
  await assert.rejects(checkpoints.select(first.id), /摘要不匹配/); assert.equal(disk.get(key), old.replace('"sequence":1', '"sequence":9'));
  const head = JSON.parse(disk.get(checkpoints.key)!); head.history.at(-1).id = 'f'.repeat(64);
  disk.set(checkpoints.key, JSON.stringify(head));
  await assert.rejects(new ContinuationCheckpoints('s', 'D:/fixture', store).open(), /损坏或绑定/);
});

test('CAS冲突留下的未提交候选不出现在历史中，也不能通过ID强行选择', async () => {
  const { disk, store } = fixture();
  const a = new ContinuationCheckpoints('s', 'D:/fixture', store), b = new ContinuationCheckpoints('s', 'D:/fixture', store);
  await a.open(); await b.open(); a.enqueue(state); await a.flush();
  b.enqueue({ ...state, taskId: 'conflicting' }); await assert.rejects(b.flush(), /CHECKPOINT_CONFLICT/);
  const orphan = [...disk.entries()].find(([key, value]) => key.includes('.history.') && JSON.parse(value).state.taskId === 'conflicting')!;
  const reader = new ContinuationCheckpoints('s', 'D:/fixture', store); await reader.open();
  assert.equal(reader.history().length, 1); await assert.rejects(reader.select(orphan[0].split('.').at(-1)!), /CHECKPOINT_NOT_AVAILABLE/);
});

test('旧格式最新检查点在第一次保存时迁移入历史，未捏造历史时间', async () => {
  const { disk, store } = fixture(); const old = new ContinuationCheckpoints('s', 'D:/fixture', store); await old.open(); old.enqueue(state); await old.flush();
  const legacy = JSON.parse(disk.get(old.key)!); delete legacy.history; delete legacy.createdAt;
  disk.set(old.key, JSON.stringify(legacy));
  const reader = new ContinuationCheckpoints('s', 'D:/fixture', store); await reader.open();
  const entry = reader.history()[0]; assert.equal(entry.createdAt, 0);
  reader.enqueue({ ...state, taskId: 'new-task' }); await reader.flush();
  assert.equal(reader.history().length, 2); assert.equal((await reader.select(entry.id)).state.taskId, 'task');
});

test('恢复命令仅接受历史摘要，不把其他参数当作授权或可执行内容', () => {
  assert.equal(resumeCheckpointSelection('checkpoint:' + 'a'.repeat(64)), 'a'.repeat(64));
  assert.equal(resumeCheckpointSelection('continue previous task'), undefined);
  for (const args of ['checkpoint:../other', 'checkpoint:' + 'a'.repeat(64) + ' --allow-all', 'checkpoint:']) {
    assert.throws(() => resumeCheckpointSelection(args), /恢复指令无效/);
  }
});
