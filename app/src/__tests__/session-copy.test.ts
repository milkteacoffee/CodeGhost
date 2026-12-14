import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copySession, forkSession } from '../api/sessionFork';
import { createContinuationTracker, selectContinuation } from '../api/continuationState';
import { prepareSessionTurn } from '../api/sessionTurn';
import { sessionTurnFixture } from './sessionTurnFixture';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { Session } from '../data/types';

const workspace = 'D:/fixture/ModelTest';
const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['verify.cjs'] } };
const workspaceChanges = { paths: [], total: 0, complete: true };
const success = { success: true, result: { success: true, exit_code: 0, workspace_changes: workspaceChanges } };
const failure = { success: false, result: { success: false, exit_code: 1 }, error: 'fixture failure' };
function sourceSession(): Session {
  const source = { ...sessionTurnFixture(), id: 'origin', title: '开发modeltest', workspacePath: workspace,
    workspaceKind: 'project' as const, messages: [{ t: 'user' as const, id: 'u1', text: '检查项目' },
      { t: 'agent' as const, id: 'a1', text: '检查未通过' }], pendingTasks: [],
    turnCount: 1, startedAt: '2026-11-18T00:00:00Z', completedAt: '2026-11-18T00:01:00Z', attention: true,
    memory: { text: '保留项目约定', turnAt: 1, updatedAt: '2026-11-18T00:00:00Z' } };
  const tracker = createContinuationTracker(source.id, workspace);
  tracker.observe(command, failure, false);
  return { ...source, continuationState: tracker.snapshot() };
}

test('完整副本重新绑定身份，保留历史、记忆和未完成证据且不共享任务预算', async () => {
  const source = sourceSession();
  const copy = copySession(source, { id: 'copied', now: '2026-11-18T01:00:00Z' });
  assert.equal(copy.parentSessionId, source.id);
  assert.equal(copy.workspacePath, source.workspacePath);
  assert.equal(copy.continuationState?.sessionId, copy.id);
  assert.notEqual(copy.continuationState?.taskId, source.continuationState?.taskId);
  assert.equal(copy.continuationState?.commands.length, 1);
  assert.deepEqual(copy.memory, source.memory);
  assert.deepEqual(copy.messages.map(message => message.text), source.messages.map(message => message.text));
  assert.equal(copy.startedAt, undefined);
  assert.equal(copy.completedAt, undefined);
  assert.equal(copy.pendingTasks, undefined);
  assert.equal(copy.attention, false);
  assert.equal(copy.createdAt, copy.updatedAt);
  const patches: Partial<Session>[] = [];
  const prepared = await prepareSessionTurn({ text: '继续开发下一个版本' },
    { session: copy, providerId: 'qwen', model: 'fixture' }, { persist: patch => { patches.push(patch); } });
  const tracker = createContinuationTracker(copy.id, workspace, prepared.continuationState);
  assert.equal(tracker.snapshot().commands.length, 1);
  tracker.observe(command, success, false);
  assert.equal(tracker.snapshot().commands.length, 0);
  assert.equal(source.continuationState?.commands.length, 1);
  assert.equal(patches.at(-1)?.continuationState?.sessionId, copy.id);
});

test('消息、配置和续做证据深度隔离，二次复制使用新的任务身份', () => {
  const source = sourceSession();
  const copy = copySession(source, { id: 'copied' });
  copy.messages[0].text = '仅修改副本';
  copy.continuationState!.commands.length = 0;
  copy.memory!.text = '仅修改副本记忆';
  assert.equal(source.messages[0].text, '检查项目');
  assert.equal(source.continuationState?.commands.length, 1);
  assert.equal(source.memory?.text, '保留项目约定');
  const next = copySession(copy, { id: 'copied-twice' });
  assert.equal(next.continuationState?.sessionId, next.id);
  assert.notEqual(next.continuationState?.taskId, copy.continuationState?.taskId);
});

test('已产生的旧副本在同工作区安全兼容，重启和重试后身份稳定', async () => {
  const source = sourceSession();
  const legacy = JSON.parse(JSON.stringify({ ...source, id: 'legacy-copy', parentSessionId: source.id }));
  const selected = selectContinuation(legacy, '继续开发下一个版本')!;
  assert.equal(selected.sessionId, legacy.id);
  assert.equal(selected.commands.length, 1);
  createContinuationTracker(legacy.id, workspace, selected);
  const patches: Partial<Session>[] = [];
  await prepareSessionTurn({ text: '继续', retry: true }, { session: legacy, providerId: 'qwen', model: 'fixture' },
    { persist: patch => { patches.push(patch); } });
  const restored = JSON.parse(JSON.stringify({ ...legacy, ...patches.at(-1) }));
  assert.equal(selectContinuation(restored, '继续')?.taskId, selected.taskId);
  assert.equal(legacy.continuationState.sessionId, source.id);
});

test('旧副本兼容Windows路径写法，普通会话也能独立续做', () => {
  const source = sourceSession();
  const legacy = { ...source, id: 'windows-copy', parentSessionId: source.id, workspacePath: 'd:\\fixture\\MODELTEST\\' };
  createContinuationTracker(legacy.id, legacy.workspacePath, selectContinuation(legacy, '继续'));
  const plain = { ...source, workspaceKind: 'default' as const };
  const copy = copySession(plain, { id: 'ordinary-copy' });
  assert.equal(copy.workspaceKind, 'default');
  createContinuationTracker(copy.id, copy.workspacePath!, selectContinuation(copy, '继续'));
});

test('外来会话、外来工作区和错误版本仍拒绝，不用修复放宽安全校验', () => {
  const source = sourceSession();
  for (const patch of [{ parentSessionId: 'unrelated' }, { workspacePath: 'D:/other' },
    { continuationState: { ...source.continuationState!, version: 2 } }]) {
    const session = { ...source, id: 'foreign', parentSessionId: source.id, ...patch } as Session;
    assert.throws(() => createContinuationTracker(session.id, session.workspacePath!, selectContinuation(session, '继续')), /会话或工作区/);
  }
  assert.throws(() => createContinuationTracker('foreign', workspace, source.continuationState!), /会话或工作区/);
  assert.throws(() => copySession({ ...source, continuationState: { ...source.continuationState!, sessionId: 'unrelated' } },
    { id: 'another' }), /会话或工作区/);
});

test('旧的截断分叉不能当作完整复制盲目重绑定', () => {
  const source = sourceSession();
  const legacy = { ...source, id: 'partial', parentSessionId: source.id,
    forkOrigin: { sessionId: source.id, messageIndex: 0 } };
  assert.throws(() => createContinuationTracker(legacy.id, workspace, selectContinuation(legacy, '继续')), /会话或工作区/);
});

test('Worktree副本保留上下文但不借原目录的执行或验证证据', async () => {
  const source = { ...sourceSession(), lastVerification: { status: 'passed' as const } };
  const copy = copySession(source, { id: 'worktree', workspacePath: 'D:/fixture/isolated' });
  assert.deepEqual(copy.messages.map(message => message.text), source.messages.map(message => message.text));
  assert.equal(copy.continuationState, null);
  assert.equal(copy.lastVerification, undefined);
  assert.deepEqual(copy.files, []);
  const prepared = await prepareSessionTurn({ text: '继续' }, { session: copy, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
  createContinuationTracker(copy.id, copy.workspacePath!, prepared.continuationState);
  assert.equal(prepared.continuationState, undefined);
});

test('末尾分叉完整继承、消息处分叉只从保留历史恢复，不带未来记忆和证据', () => {
  const source = sourceSession();
  source.messages.push({ t: 'user', id: 'u2', text: '下一轮' });
  const whole = forkSession(source, { id: 'whole', messageIndex: source.messages.length }).session;
  createContinuationTracker(whole.id, workspace, selectContinuation(whole, '继续'));
  assert.equal(whole.continuationState?.commands.length, 1);
  const partial = forkSession(source, { id: 'partial', messageIndex: 2 }).session;
  assert.equal(partial.continuationState, undefined);
  assert.equal(partial.memory, undefined);
  assert.equal(partial.turnCount, 1);
  createContinuationTracker(partial.id, workspace, selectContinuation(partial, '继续'));
});

test('明确新任务边界和空会话保留，不自动恢复已清空的失败', () => {
  const source = { ...sourceSession(), continuationState: null };
  assert.equal(copySession(source, { id: 'cleared' }).continuationState, null);
  assert.equal(selectContinuation(copySession(sourceSession(), { id: 'new-task' }), '新任务：编写函数'), undefined);
  const empty = copySession({ ...source, messages: [] }, { id: 'empty' });
  assert.deepEqual(empty.messages, []);
});

test('运行态、流式未结束和相同ID不能复制', () => {
  const source = sourceSession();
  assert.throws(() => copySession({ ...source, status: 'run' }, { id: 'x' }), /正在运行/);
  assert.throws(() => copySession({ ...source, streamText: '生成中' }, { id: 'x' }), /生成/);
  assert.throws(() => copySession(source, { id: source.id }), /独立/);
  assert.throws(() => copySession(source, { id: ' ' }), /独立/);
});

test('复制后经过生产prepareSessionTurn与runAgent真实循环，工具成功可解除副本旧失败', async () => {
  const storage = new Map<string, string>();
  const nativeCommands: string[] = [];
  const invoke = createPersistentKvFixture(async (name: string) => {
    if (name === 'get_api_key') return 'fixture-key';
    if (name === 'path_exists') return { success: true, data: false };
    if (name === 'exec_command') { nativeCommands.push(name); return { success: true, exit_code: 0, stdout: 'PASS', stderr: '', workspace_changes: workspaceChanges }; }
    return null;
  });
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    window: { dispatchEvent: () => true, __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
  const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
  const { runAgent } = await import('../api/agent');
  saveProviderOverride('qwen', { enabled: true, models: ['fixture'] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
  let requests = 0;
  let firstRequest = '';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    if (requests === 0) firstRequest = String(init?.body || '');
    const delta = requests++ === 0 ? { tool_calls: [{ index: 0, id: 'copy-command', type: 'function',
      function: { name: 'exec_command', arguments: JSON.stringify(command.arguments) } }] } : { content: '检查完成' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const source = sourceSession();
    const copy = copySession(source, { id: 'agent-copy' });
    const prepared = await prepareSessionTurn({ text: '继续运行检查' }, { session: copy, providerId: 'qwen', model: 'fixture' }, { persist: () => {} });
    const result = await runAgent('继续运行检查', { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key',
      mode: 'fullauto', maxIterations: 4, sessionId: copy.id, workspacePath: workspace,
      continuationState: prepared.continuationState, history: prepared.history });
    assert.ok(requests >= 2);
    assert.ok(firstRequest.includes('检查项目'));
    assert.ok(nativeCommands.length >= 1);
    assert.equal(result.continuationState?.sessionId, copy.id);
    assert.equal(result.continuationState?.commands.length, 0);
    assert.equal(source.continuationState?.commands.length, 1);
  } finally { globalThis.fetch = originalFetch; }
});
