import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../data/types';
import { executeScheduledTask } from '../api/scheduledTaskExecution';
import { persistentStorage } from '../api/persistentKv';
import { saveProviderOverride } from '../api/providerConfigStore';
import { localTaskTimeZone, type ScheduledTask, type ScheduledRun } from '../api/scheduledTaskTypes';
import type { executeHeadless } from '../api/headless';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } } });
const task: ScheduledTask = { id: 'fixture-task', name: '合成定时检查', prompt: '只读检查项目', workspace: 'D:/fixture/project',
  providerId: 'deepseek', model: 'fixture-text', schedule: { kind: 'daily', time: '09:00' },
  allowWrite: false, budget: 1, timeoutMinutes: 1, enabled: true, timeZone: localTaskTimeZone(), updatedAt: 1, nextRunAt: 2 };
const run: ScheduledRun = { id: 'fixture-run', taskId: task.id, taskName: task.name, scheduledAt: 2,
  startedAt: Date.now(), status: 'running', sessionId: 'scheduled-fixture', summary: 'fixture' };

function configured() {
  storage.clear();
  saveProviderOverride('deepseek', { enabled: true, models: ['fixture-text'],
    pricing: { 'fixture-text': { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2 } } });
}
function host(execute?: typeof executeHeadless) {
  const sessions: Session[] = [];
  return { sessions, persist: async (session: Session) => { sessions.push(structuredClone(session)); },
    credentials: async () => 'fixture-independent-not-a-real-key',
    authorize: async (path: string) => ({ path, name: 'fixture', has_git: false }),
    instructions: async () => '合成项目规则', execute: execute ?? (async () => ({ success: true,
      exitCode: 0, text: '合成结果', payload: {} })) };
}

test('独立会话、锁定模型、只读权限与单次较小预算传给现有执行器', async () => {
  configured(); persistentStorage.setItem('codeghost.usage-budget.v1', JSON.stringify({ task: 0.5 }));
  const mocked = host(async (request, options) => {
    assert.equal(request.model, task.model); assert.equal(request.allowWrite, false); assert.equal(request.maxRounds, 12);
    assert.equal(options?.session?.id, run.sessionId);
    assert.equal(options?.projectInstructions, '合成项目规则');
    assert.equal(options?.taskUsageBudget?.snapshot()?.limit, 0.5);
    assert.equal(options?.resolveModel?.().providerId, 'deepseek');
    assert.equal(await options?.onApprovalRequest?.({ highRisk: true } as never), 'reject');
    assert.equal(await options?.onApprovalRequest?.({ highRisk: false } as never), 'reject');
    assert.equal(await options?.onTaskBudgetExceeded?.({} as never), false);
    await options?.persistSession?.({ ...options.session!, status: 'done', messages: [{ t: 'text', text: '合成结果' }] });
    return { success: true, exitCode: 0, text: '合成结果', payload: {} };
  });
  const result = await executeScheduledTask(task, run, new AbortController().signal, mocked);
  assert.equal(result.success, true);
  assert.equal(mocked.sessions[1].status, 'run');
  assert.equal(mocked.sessions.at(-1)?.status, 'done');
  assert.equal(mocked.sessions.at(-1)?.attention, true);
  assert.equal(mocked.sessions.at(-1)?.messages[0].t, 'text');
  assert.ok(mocked.sessions.every(session => session.id === run.sessionId));
});

test('缺凭据、模型被删除、停用、缺价、生成专用模型均在模型请求前拒绝', async () => {
  for (const scenario of ['key', 'removed', 'disabled', 'pricing', 'image'] as const) {
    configured(); let calls = 0;
    const mocked = host(async () => { calls++; throw new Error('不得执行'); });
    let selected = task;
    if (scenario === 'key') { mocked.credentials = async () => ''; }
    if (scenario === 'removed') { selected = { ...task, model: 'unselected-model' }; }
    if (scenario === 'disabled') { saveProviderOverride('deepseek', { enabled: false }); }
    if (scenario === 'pricing') { saveProviderOverride('deepseek', { pricing: {} }); }
    if (scenario === 'image') {
      saveProviderOverride('deepseek', { models: ['dall-e-3'] }); selected = { ...task, model: 'dall-e-3' };
    }
    const result = await executeScheduledTask(selected, run, new AbortController().signal, mocked);
    assert.equal(result.success, false, scenario); assert.equal(calls, 0, scenario);
    assert.equal(mocked.sessions.at(-1)?.status, 'err');
  }
});

test('模型失败与停止未确认不标成功；预检取消不调用模型', async () => {
  configured();
  const failed = host(async () => ({ success: false, exitCode: 6, text: 'fixture', payload: { failureKind: 'stop_unconfirmed' } }));
  const result = await executeScheduledTask(task, run, new AbortController().signal, failed);
  assert.equal(result.stopUnconfirmed, true); assert.equal(failed.sessions.at(-1)?.status, 'err');
  const controller = new AbortController(); let calls = 0;
  const cancelled = host(async () => { calls++; throw new Error('不得执行'); });
  cancelled.credentials = async () => { controller.abort(); return 'fixture'; };
  await executeScheduledTask(task, run, controller.signal, cancelled);
  assert.equal(calls, 0); assert.equal(cancelled.sessions.at(-1)?.status, 'pending');
});

test('持久化失败上抛并保留失败，不报告模型成功', async () => {
  configured(); const mocked = host();
  mocked.persist = async () => { throw new Error('fixture storage failure'); };
  await assert.rejects(executeScheduledTask(task, run, new AbortController().signal, mocked), /storage failure/);
});

test('后台会话新增与更新不改变当前选择、输入草稿和工作区', async () => {
  const { initialState, reducer } = await import('../store/store');
  const original = { ...initialState, sessionId: 'current', workspacePath: 'D:/current', draftRevision: 12 };
  const session: Session = { id: run.sessionId!, title: '定时结果', model: task.model, time: '', status: 'run',
    badge: ['run', '运行中'], meta: '', chips: [], files: [], messages: [], workspacePath: task.workspace };
  const created = reducer(original, { type: 'UPSERT_BACKGROUND_SESSION', payload: session });
  assert.equal(created.sessionId, 'current'); assert.equal(created.workspacePath, 'D:/current');
  assert.equal(created.draftRevision, 12); assert.equal(created.sessions.work.length, 1);
  const updated = reducer(created, { type: 'UPSERT_BACKGROUND_SESSION', payload: { ...session, status: 'done' } });
  assert.equal(updated.sessions.work.length, 1); assert.equal(updated.sessions.work[0].status, 'done');
  assert.equal(updated.sessionId, 'current');
});
