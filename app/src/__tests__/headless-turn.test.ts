import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { Session } from '../data/types';
import { createHeadlessSession } from '../api/headlessSession';
import { executeHeadless } from '../api/headless';
import { projectTaskCompletion } from '../api/taskOutcome';
import { sessionTurnFixture } from './sessionTurnFixture';
import { markExecutionFailure } from '../api/executionFailure';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });

const fixture = sessionTurnFixture();
const request = { prompt: '继续', workspace: '/workspace/fixture', outputFormat: 'json' as const, allowWrite: false };
const next = createHeadlessSession(request);
assert.match(next.id, /^headless-/);
assert.equal(next.turnCount, 0);
assert.deepEqual(next.messages, []);
assert.equal(createHeadlessSession({ ...request, model: 'selected' }).model, 'selected');
assert.deepEqual(createHeadlessSession(request, fixture), fixture);
assert.throws(() => createHeadlessSession(request, { ...fixture, archivedAt: 'archived' }), /归档/);
assert.throws(() => createHeadlessSession(request, { ...fixture, status: 'run' }), /另一端执行/);
assert.throws(() => createHeadlessSession(request, { ...fixture, workspacePath: undefined }), /不匹配/);
assert.throws(() => createHeadlessSession({ ...request, workspace: '/workspace/Fixture' }, fixture), /不匹配/);
assert.doesNotThrow(() => createHeadlessSession({ ...request, workspace: 'D:/Workspace/' },
  { ...fixture, workspacePath: 'd:\\workspace' }));
assert.doesNotThrow(() => createHeadlessSession({ ...request, workspace: 'D:/' },
  { ...fixture, workspacePath: 'd:\\' }));
assert.doesNotThrow(() => createHeadlessSession({ ...request, workspace: '/' },
  { ...fixture, workspacePath: '/' }));
assert.doesNotThrow(() => createHeadlessSession({ ...request, workspace: '//Server/Share' },
  { ...fixture, workspacePath: '\\\\server\\share\\' }));

const forbidRun = async () => assert.fail('校验失败或取消不得启动 Agent');
const mismatch = await executeHeadless({ ...request, workspace: '/another' },
  { session: fixture, run: forbidRun });
assert.equal(mismatch.success, false);
assert.match(mismatch.text, /不匹配/);
const canceled = await executeHeadless(request, { signal: AbortSignal.abort(), run: forbidRun });
assert.equal(canceled.success, false);
assert.equal(canceled.exitCode, 5);
assert.equal(canceled.payload.exitCode, 5);
const unwritable = await executeHeadless(request, {
  run: forbidRun, persistSession: () => { throw new Error('disk unavailable'); },
});
assert.equal(unwritable.success, false);
assert.match(unwritable.text, /disk unavailable/);
assert.equal(unwritable.exitCode, 6);
assert.equal(mismatch.exitCode, 2);
for (const [kind, code] of [['configuration', 3], ['provider', 4], ['internal', 6]] as const) {
  const error = markExecutionFailure(new Error('相同错误文本，不用于猜测类型'), kind);
  const result = await executeHeadless(request, { run: async () => { throw error; } });
  assert.equal(result.exitCode, code);
  assert.equal(result.payload.exitCode, code);
  assert.equal(result.text, error.message);
}

const snapshots: Session[] = [];
const attachmentContent = [{ type: 'text' as const, text: '检查所附截图' },
  { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AQID' } }];
const executed = await executeHeadless(request, {
  userContent: attachmentContent,
  attachmentMetadata: [{ name: 'fixture.png', kind: 'image', size: 3 }],
  persistSession: async session => { snapshots.push(session); },
  run: async (_prompt, options) => {
    assert.deepEqual(options.userContent, attachmentContent, 'IDE 图片通过共享 Agent 的多模态入口发送');
    options.onToolCall?.({ id: 'fixture-tool', name: 'read_file', arguments: { path: 'fixture.ts' } },
      { success: true, data: 'fixture' });
    options.onToolCall?.({ id: 'failed-tool', name: 'list_dir', arguments: {} },
      { success: false, error: 'fixture denied' });
    options.onPlanUpdate?.({ status: 'interrupted', summary: '仅为合成计划', steps: [] });
    return {
      text: '合成回复', thinking: '', providerId: 'qwen', model: 'fixture',
      usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
      switched: false, toolCalls: 2, rejectedCalls: 0, mutated: false,
    };
  },
});
assert.equal(executed.success, true, JSON.stringify(executed.payload));
const stored = snapshots.at(-1)!;
assert.deepEqual(stored.messages.find(message => message.t === 'user')?.attachments,
  [{ name: 'fixture.png', kind: 'image', size: 3 }], '附件展示元数据跟随真实任务持久化');
assert.equal(stored.messages.filter(message => message.t === 'tools').length, 2);
assert.equal(stored.messages.find(message => message.t === 'plan')?.plan?.status, 'interrupted');
assert.equal(stored.messages.at(-1)?.text, '合成回复');
assert.equal(stored.turnCount, 1);
assert.equal(snapshots[0].status, 'run', '准备阶段先同步运行状态，另一端不能重复执行');
const persistedCount = snapshots.find(snapshot => snapshot.messages.some(message => message.t === 'user'))!.messages.length;
assert.equal(persistedCount, 1, '保存回调必须接收快照而非持续突变对象');
assert.equal(stored.status, 'done');
for (const returnsAfterAbort of [false, true]) {
  const controller = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  const canceledDuringRun = await executeHeadless(request, {
    signal: controller.signal, onEvent: event => events.push(event),
    run: async () => {
      controller.abort(new Error('用户停止任务'));
      if (!returnsAfterAbort) throw controller.signal.reason;
      return {
        text: '迟到的成功回复', thinking: '', providerId: 'qwen', model: 'fixture',
        usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
        switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false,
      };
    },
  });
  assert.equal(canceledDuringRun.exitCode, 5);
  assert.equal(canceledDuringRun.success, false);
  assert.equal(events.some(event => event.type === 'result' && event.success), false);
}
const transportAbort = await executeHeadless(request, {
  run: async () => { throw new DOMException('传输连接断开', 'AbortError'); },
});
assert.notEqual(transportAbort.exitCode, 5, '没有用户信号的传输 AbortError 不能冒充用户中断');
for (const flag of [
  { budgetExhausted: true }, { planIncomplete: true }, { planningFailed: true },
  { stalled: true }, { summaryFailure: '总结接口失败' }, { planRejected: true },
  { rejectedCalls: 1 }, { verification: { status: 'failed' as const } },
  { verification: { status: 'not-run' as const } }, { editIncomplete: true },
]) {
  const events: Array<Record<string, unknown>> = [];
  const result = await executeHeadless(request, {
    onEvent: event => events.push(event),
    run: async () => ({
      text: '模型声称已经完成', thinking: '', providerId: 'qwen', model: 'fixture',
      usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
      switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false, ...flag,
    }),
  });
  assert.equal(result.success, false, JSON.stringify(flag));
  assert.equal(result.exitCode, 1);
  assert.equal(result.payload.success, false);
  assert.equal((result.payload.session as Session).status, projectTaskCompletion({ rejectedCalls: 0, ...flag }, 0).status);
  assert.equal(events.find(event => event.type === 'result')?.success, false);
  assert.equal(events.find(event => event.type === 'result')?.exitCode, 1);
}
console.log('PASS headless 会话隔离、归档保护、取消、存储失败、工具/计划记录和异步落盘');
const workspaceTests = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1',
  'scripts/session-workspace.test.mjs', 'scripts/native-session-workspace.test.mjs'], { encoding: 'utf8', timeout: 30_000 });
assert.equal(workspaceTests.status, 0, workspaceTests.stdout + workspaceTests.stderr);
console.log('PASS CLI/GUI共享会话路径、续做身份、压缩与权限边界专项（显式HTTP/KV夹具）');
