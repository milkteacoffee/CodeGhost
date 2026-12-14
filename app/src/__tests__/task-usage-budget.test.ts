import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { isolateLocalBudgetAdmission } from './local-budget-fixture';
isolateLocalBudgetAdmission();
const storage = new Map<string, string>();
const invokeFixture = createPersistentKvFixture(async command => command === 'path_exists'
  ? { success: true, data: false } : 'fixture-key');
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: invokeFixture }, __TAURI__: { core: { invoke: invokeFixture } } } });
const { TaskUsageBudget, TaskBudgetPaused } = await import('../api/taskUsageBudget');
const { persistentStorage } = await import('../api/persistentKv');
const { USAGE_BUDGET_KEY } = await import('../api/usageBudget');
const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
const { runAgent } = await import('../api/agent');
const { restrictSubAgentOptions } = await import('../api/subAgentDispatch');
const { createRequestDeadline } = await import('../api/requestDeadline');
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], pricing: { fixture: { inputPerMillion: 1000, outputPerMillion: 1000 } } });
saveModelRoutingConfig({ strategy: 'architect-executor', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
  architect: { providerId: 'qwen', model: 'fixture' }, executor: { providerId: 'qwen', model: 'fixture' } });
const event = { providerId: 'qwen', model: 'fixture', probe: false, outcome: 'success' as const, durationMs: 1, usage: { inputTokens: 1000, outputTokens: 0 } };
let release!: (value: boolean) => void;
let prompts = 0;
const budget = new TaskUsageBudget(1, async () => { prompts++; return new Promise(resolve => { release = resolve; }); });
budget.observe(event);
const first = budget.beforeRequest();
const second = budget.beforeRequest();
assert.equal(prompts, 1, '共享任务仅产生一个待确认');
release(true);
await first; await second;
assert.equal(budget.snapshot()?.limit, 2);
budget.observe({ ...event, model: 'unknown' });
assert.equal(budget.snapshot()?.unpriced, 1);
let zeroPrompts = 0;
let releaseZero!: (value: boolean) => void;
const zeroBudget = new TaskUsageBudget(0, async () => { zeroPrompts++; return new Promise(resolve => { releaseZero = resolve; }); });
let zeroFirstReady = false;
const zeroFirst = zeroBudget.beforeRequest().then(() => { zeroFirstReady = true; });
assert.equal(zeroPrompts, 1, '零额度第一次请求先等待确认');
assert.equal(zeroFirstReady, false, '未确认前不能继续第一次请求');
releaseZero(true);
await zeroFirst;
assert.equal(zeroFirstReady, true);
zeroBudget.observe(event);
assert.equal(zeroBudget.snapshot()?.spent, 1);
assert.equal(zeroBudget.snapshot()?.limit, 0, '允许一次不会给零额度任务新增额度');
let zeroSecondReady = false;
const zeroSecond = zeroBudget.beforeRequest().then(() => { zeroSecondReady = true; });
assert.equal(zeroPrompts, 2, '零额度下一次请求仍必须单独确认');
assert.equal(zeroSecondReady, false, '第一次允许不能提前放行下一次请求');
releaseZero(true);
await zeroSecond;
assert.equal(zeroSecondReady, true);
assert.equal(zeroBudget.snapshot()?.limit, zeroBudget.snapshot()?.spent, '确认后仍没有下一次请求的余额');
const stopped = new TaskUsageBudget(0);
await assert.rejects(() => stopped.beforeRequest(), TaskBudgetPaused);
const controller = new AbortController();
const pending = new TaskUsageBudget(0, () => new Promise(() => {})).beforeRequest(controller.signal);
controller.abort();
await assert.rejects(pending, { name: 'AbortError' });
const deadline = createRequestDeadline(20);
await deadline.pauseFor(() => new Promise(resolve => setTimeout(resolve, 60)));
deadline.check(); deadline.dispose();
let requests = 0;
globalThis.fetch = async () => {
  requests++;
  return new Response('data: {"choices":[{"delta":{"content":"实际测试回复"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000,"completion_tokens":1}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
// 本用例验证费用中断，给完整系统与工具上下文留出空间，避免先触发无关的窗口门。
const options = { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', maxIterations: 1, maxContextTokens: 64000 };
persistentStorage.setItem(USAGE_BUDGET_KEY, '{"task":1}');
let resume!: (value: boolean) => void;
let noticeReady!: () => void;
const paused = new Promise<void>(resolve => { noticeReady = resolve; });
const execution = runAgent('只回答测试文本', { ...options, onTaskBudgetExceeded: async notice => {
  assert.ok(notice.spent >= 1); noticeReady();
  return new Promise(resolve => { resume = resolve; });
} });
await paused;
assert.equal(requests, 1, '架构完成后暂停，执行模型尚未发送');
resume(true);
await execution;
assert.equal(requests, 2, '恢复后只发执行请求，不重放架构');
requests = 0;
await assert.rejects(() => runAgent('拒绝预算继续', { ...options, onTaskBudgetExceeded: async () => false }), TaskBudgetPaused);
assert.equal(requests, 1);
requests = 0;
persistentStorage.setItem(USAGE_BUDGET_KEY, '{"task":0}');
await assert.rejects(() => runAgent('无人值守预算', options), TaskBudgetPaused);
assert.equal(requests, 0);
const shared = new TaskUsageBudget(1);
assert.equal(restrictSubAgentOptions({ ...options, taskUsageBudget: shared }).taskUsageBudget, shared);
persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
const { summarizeContext } = await import('../api/contextSummary');
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {}, cheapModel: { providerId: 'qwen', model: 'fixture' } });
const summary = { role: 'user' as const, content: '摘要'.repeat(500) };
const windowFixture = { messages: [summary], summary, dropped: [{ role: 'user' as const, content: '原始证据' }] };
requests = 0;
await assert.rejects(() => summarizeContext(windowFixture, { ...options, onUsage: () => {}, taskUsageBudget: new TaskUsageBudget(0) }), TaskBudgetPaused);
assert.equal(requests, 0, '摘要拒绝不能被自动降级吞掉');
await summarizeContext(windowFixture, { ...options, timeoutMs: 20, onUsage: () => {},
  taskUsageBudget: new TaskUsageBudget(0, () => new Promise(resolve => setTimeout(() => resolve(true), 60))) });
assert.equal(requests, 1, '摘要人工确认超过传输超时仍可恢复发送');
const { runBigCompaction } = await import('../api/sessionMemory');
const { executeHeadless } = await import('../api/headless');
const { sessionTurnFixture } = await import('./sessionTurnFixture');
requests = 0;
const memoryBudget = new TaskUsageBudget(0);
const deniedMemory = await runBigCompaction(undefined, ['需要整理的历史'], { ...options, taskUsageBudget: memoryBudget });
assert.equal(deniedMemory.degraded, true);
assert.equal(requests, 0, '后台整理额度为零时只机械折叠，不发模型请求');
await assert.rejects(() => memoryBudget.beforeRequest(), TaskBudgetPaused);
const delayedMemory = await runBigCompaction(undefined, ['需要整理的历史'], { ...options, timeoutMs: 20,
  taskUsageBudget: new TaskUsageBudget(0, () => new Promise(resolve => setTimeout(() => resolve(true), 60))) });
assert.equal(delayedMemory.degraded, false, '人工续额不受后台记忆短超时打断');
assert.equal(requests, 1);
persistentStorage.setItem(USAGE_BUDGET_KEY, '{"task":1}');
requests = 0;
let notices = 0;
const budgetHistory = sessionTurnFixture();
for (const message of budgetHistory.messages.slice(0, 500)) {
  if (message.text) message.text = message.text.repeat(8);
}
const headless = await executeHeadless({ prompt: '继续', workspace: '/workspace/fixture', outputFormat: 'json', allowWrite: false }, {
  session: budgetHistory, checkpoint: false, resolveModel: () => options, maxContextTokens: 24_000,
  onTaskBudgetExceeded: async notice => { notices++; assert.ok(notice.spent >= 1); return false; },
});
assert.equal(headless.success, false);
assert.match(headless.text, /单任务成本已达上限/);
assert.equal(notices, 1);
assert.equal(requests, 1, '准备阶段记忆请求与主任务共享额度，主任务不得重新获得一档');
persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
const { compactSessionMessages } = await import('../api/sessionCompact');
const manualMessages = Array.from({ length: 8 }, () => ({ t: 'user' as const, text: '保留真实记录' }));
requests = 0;
await assert.rejects(() => compactSessionMessages(manualMessages, { ...options, taskUsageBudget: new TaskUsageBudget(0) }), TaskBudgetPaused);
assert.equal(requests, 0, '手动压缩经真实请求层验证零预算无网络请求');
const manualBudget = new TaskUsageBudget(2);
await compactSessionMessages(manualMessages, { ...options, taskUsageBudget: manualBudget });
assert.equal(requests, 1);
assert.equal(manualBudget.snapshot()?.spent, 1.001, '手动压缩只扣一次真实请求费用');
console.log('PASS 单任务预算：架构/执行及后台记忆共享额度、headless续额回调、手动压缩真实请求层只扣一次、零请求拒绝、人工确认超时暂停');
const permissions = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/task-budget-permission.test.mjs'], {
  encoding: 'utf8', timeout: 30_000,
});
assert.equal(permissions.status, 0, permissions.stdout + permissions.stderr);
console.log('PASS 零额度逐请求审批16项专项（显式HTTP/KV夹具，非真实Provider）');
const sharedApprovals = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1',
  'scripts/task-budget-shared.test.mjs'], { encoding: 'utf8', timeout: 30_000 });
assert.equal(sharedApprovals.status, 0, sharedApprovals.stdout + sharedApprovals.stderr);
console.log('PASS 正额度共享审批独立取消专项（显式HTTP/KV夹具，非真实Provider）');
const nativeApprovals = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1',
  'scripts/task-budget-approval.test.mjs', 'scripts/native-budget.test.mjs'], { encoding: 'utf8', timeout: 30_000 });
assert.equal(nativeApprovals.status, 0, nativeApprovals.stdout + nativeApprovals.stderr);
console.log('PASS 原生CLI预算续额与终端逐次确认专项（显式HTTP/KV夹具，非真实Provider）');
const admission = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-timeout=15000',
  'scripts/task-budget-admission.test.mjs', 'scripts/task-budget-admission-request.test.mjs'], {
  encoding: 'utf8', timeout: 30_000,
});
assert.equal(admission.status, 0, admission.stdout + admission.stderr);
console.log('PASS 有限任务结算前并发准入专项（显式HTTP/KV夹具，非真实Provider）');
const deadlines = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-timeout=15000',
  'scripts/request-deadline-pause.test.mjs', 'scripts/compaction-budget-deadline.test.mjs'], {
  encoding: 'utf8', timeout: 30_000,
});
assert.equal(deadlines.status, 0, deadlines.stdout + deadlines.stderr);
console.log('PASS 预算等待保留时限余额、重叠暂停及取消专项（显式HTTP/KV与时钟夹具，非真实Provider）');
