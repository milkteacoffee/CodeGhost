import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { persistentStorage } from '../api/persistentKv';
import { projectTaskCompletion, taskOutcome, taskInterruption } from '../api/taskOutcome';
import { SUMMARY_CONTINUE_PROMPT, taskFollowupPrompt } from '../api/taskCompletion';
import { installPersistentKvFixture } from './persistent-kv-fixture';

for (const [patch, label] of [
  [{ planningFailed: true }, '计划未生成'],
  [{ stalled: true }, '待继续'],
  [{ planIncomplete: true }, '待继续'],
  [{ budgetExhausted: true }, '待继续'],
  [{ summaryFailure: 'API_400: summary unavailable' }, '总结未生成'],
  [{ planRejected: true }, '已取消'],
  [{ rejectedCalls: 1 }, '待继续'],
  [{ verification: { status: 'failed' } }, '验证失败'],
  [{ verification: { status: 'not-run' } }, '待验证'],
] as const) {
  const outcome = taskOutcome({ rejectedCalls: 0, ...patch });
  assert.equal(outcome.incomplete, true);
  assert.equal(outcome.label, label);
  assert(outcome.reason, '未完成状态必须给出原因供 Hook 和界面使用');
}
assert.equal(taskOutcome({ rejectedCalls: 0 }).incomplete, false, '只读回复可以正常结束');
assert.equal(taskOutcome({ rejectedCalls: 0, verification: { status: 'passed' } }).label, '已完成');

// 总结失败独立成立：即便没有任何其他失败标记，也不能报完成。
const summaryOnly = taskOutcome({ rejectedCalls: 0, summaryFailure: 'API_400: summary unavailable' });
assert.equal(summaryOnly.incomplete, true, '只有总结失败时任务仍属未完成');
assert.match(summaryOnly.reason, /最终总结未生成.*API_400/, '原因必须指向总结失败本身');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, summaryFailure: 'API_400' }, 1).status, 'err', '总结失败不得投影为 done');
assert.equal(projectTaskCompletion({ rejectedCalls: 0, summaryFailure: 'API_400' }, 1).badge[1], '总结未生成');
// 预算标记常与总结失败同时出现，不能让它掩盖真实原因。
const maskedByBudget = taskOutcome({ rejectedCalls: 0, budgetExhausted: true, summaryFailure: 'API_400' });
assert.equal(maskedByBudget.label, '总结未生成', '总结失败优先于预算耗尽');
assert.match(maskedByBudget.reason, /最终总结未生成/, '原因不能退化成预算耗尽');

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
let failTools = false;
let cyclePeriod = 0;
const cycleRequests: string[] = [];
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: async (command: string) => {
    if (command === 'get_api_key') return 'test-key';
    if (command === 'workspace_code_version') return { fingerprint: '1'.repeat(64), files: 0, scope: 'non-ignored-workspace', capturedAt: 1 };
    if (command === 'path_exists') return { success: true, data: false };
    if (command === 'exec_command') return { success: true, stdout: '', stderr: '', exit_code: 0 };
    if (failTools && command === 'get_cwd') throw new Error('工作区不可用');
    if (cyclePeriod && command === 'read_file') throw new Error('文件不可用');
    return { success: true, data: 'D:/test' };
  } } },
};
(globalThis as any).window.__TAURI_INTERNALS__ = { invoke: (globalThis as any).window.__TAURI__.core.invoke };
let calls = 0;
globalThis.fetch = async (_input, init) => {
  calls++;
  if (cyclePeriod) cycleRequests.push(String(init?.body || ''));
  const content = cyclePeriod
    ? `\`\`\`tool\n${JSON.stringify({ name: 'read_file', arguments: { path: `missing-${(calls - 1) % cyclePeriod}.ts` } })}\n\`\`\``
    : calls <= 8 && Boolean(JSON.parse(String(init?.body || '{}')).tools?.length)
    ? '```tool\n{"name":"get_cwd","arguments":{}}\n```'
    : '项目任务完成';
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(content) }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
};
installPersistentKvFixture();
const { runAgent } = await import('../api/agent');
const { getAgentSettings, normalizeExecutionRoundBudget } = await import('../api/agentSettings');
assert.equal(getAgentSettings().executionRoundBudget, 40, '旧配置默认迁移到四十轮');
persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ executionRoundBudget: 80 }));
assert.equal(getAgentSettings().executionRoundBudget, 80, '重新读取时保留用户选择');
assert.equal(normalizeExecutionRoundBudget(Infinity), 40);
assert.equal(normalizeExecutionRoundBudget(-10), 1);
assert.equal(normalizeExecutionRoundBudget(10000), 200);
persistentStorage.removeItem('codeghost.agent-settings.v1');
const options = { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'autoedit' as const };
persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ hooksEnabled: true, hooks: ['task_complete', 'task_error'].map(event => ({ id: event, name: event, event, command: 'test-hook', timeoutSeconds: 1, failurePolicy: 'continue', enabled: true })) }));
const hookEvents: string[] = [];
const tracedOptions = { ...options, onHook: (event: { event: string }) => hookEvents.push(event.event) };
const complete = await runAgent('完成多步骤任务', tracedOptions);
assert.equal(calls, 9, '默认预算允许任务超过旧版六轮上限');
assert.equal(complete.text, '项目任务完成');
assert.equal(complete.budgetExhausted, false);
assert.deepEqual(hookEvents.splice(0), ['task_complete']);
calls = 0;
const exhausted = await runAgent('完成多步骤任务', { ...tracedOptions, maxIterations: 2 });
assert.equal(calls, 3, '显式预算只额外允许一次无工具总结');
assert.match(exhausted.text, /预算已用完.*尚未确认完成/);
assert.equal(exhausted.budgetExhausted, true);
assert.deepEqual(hookEvents.splice(0), ['task_error'], '预算耗尽不触发完成自动化');
calls = 0;
failTools = true;
const stalled = await runAgent('完成多步骤任务', tracedOptions);
assert.equal(calls, 5, '重复失败第五轮停止，不继续消耗剩余预算或调用总结');
assert.equal(stalled.stalled, true);
assert.equal(stalled.budgetExhausted, false, '重复失败与预算耗尽是不同原因');
assert.match(stalled.text, /重复失败五次/);
assert.deepEqual(hookEvents.splice(0), ['task_error'], '重复失败不触发完成自动化');
for (const period of [2, 3]) {
  cyclePeriod = period;
  calls = 0;
  cycleRequests.length = 0;
  const cyclic = await runAgent('诊断交替失败的文件读取', tracedOptions);
  assert.equal(calls, period * 5, '执行链在第五个失败周期结束，不额外请求总结');
  assert.equal(cyclic.stalled, true);
  assert.equal(cyclic.budgetExhausted, false);
  assert.equal(taskOutcome(cyclic).incomplete, true);
  assert.deepEqual(hookEvents.splice(0), ['task_error'], '交替失败不得触发任务完成 Hook');
  assert(cycleRequests.some(body => body.includes('不要原样循环重试')), '重新规划提示必须进入后续模型请求');
}
cyclePeriod = 0;
const { createProgressGuard } = await import('../api/progressGuard');
const guard = createProgressGuard();
const tool = [{ name: 'exec_command', arguments: { cmd: 'npm', args: ['test'] } }];
const failedCommand = [{ success: true, result: { success: false, exit_code: 1 } }];
assert.equal(guard([{ ...tool[0], id: 'a' } as any], failedCommand), 'continue');
assert.equal(guard([{ ...tool[0], id: 'b' } as any], failedCommand), 'continue');
assert.equal(guard([{ ...tool[0], id: 'c' } as any], failedCommand), 'replan', '调用ID变化不影响相同失败识别');
assert.equal(guard(tool, [{ success: true, result: { success: true, exit_code: 0 } }]), 'continue');
assert.equal(guard(tool, failedCommand), 'continue', '成功轮次重置失败连续计数');
for (const period of [2, 3]) {
  const cycleGuard = createProgressGuard();
  for (let round = 0; round < period * 5; round += 1) {
    const outcome = cycleGuard([{ name: 'exec_command', arguments: { cmd: `missing-${round % period}` } }], failedCommand);
    if (round === period * 3 - 1) assert.equal(outcome, 'replan');
    if (round === period * 5 - 1) assert.equal(outcome, 'stop', '交替失败不能绕过无进展检测');
  }
}
const diagnosticGuard = createProgressGuard();
for (let round = 0; round < 30; round += 1) {
  assert.equal(diagnosticGuard([{ name: 'exec_command', arguments: { cmd: `different-${round}` } }], failedCommand), 'continue', '不同诊断不误判为循环');
}
console.log('长任务默认预算与耗尽提示测试通过');

failTools = false;
calls = 0;
let approvalShown = false;
const noPlan = await runAgent('必须先提供结构化计划', {
  ...tracedOptions, mode: 'plan',
  onPlanReady: async () => { approvalShown = true; return { kind: 'approve' }; },
});
assert.equal(noPlan.planningFailed, true);
assert.equal(noPlan.mutated, false);
assert.equal(approvalShown, false, '没有结构化计划不得进入批准或执行阶段');
assert.equal(noPlan.toolCalls, 2, '调研工具计数不得丢失');
assert.deepEqual(hookEvents.splice(0), ['task_error'], '计划生成失败不得触发完成自动化');

calls = 0;
globalThis.fetch = async () => {
  if (++calls > 1) return new Response('summary unavailable', { status: 400 });
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta('```tool\n{"name":"get_cwd","arguments":{}}\n```') }] })}\n\ndata: [DONE]\n\n`);
};
const summaryFailed = await runAgent('执行后总结', { ...tracedOptions, maxIterations: 1, sessionId: 'summary-failure', workspacePath: 'D:/test' });
assert.equal(summaryFailed.toolCalls, 1, '总结失败仍保留已完成工具证据');
assert.match(summaryFailed.text, /最终总结请求未完成.*API_400/s);
assert.match(summaryFailed.summaryFailure ?? '', /API_400/, '总结失败原因必须随结果返回，而不是只写在文本里');
assert.equal(taskOutcome(summaryFailed).incomplete, true, '总结失败不得冒充成功');
assert.equal(taskOutcome(summaryFailed).label, '总结未生成');
assert.match(taskOutcome(summaryFailed).reason, /最终总结未生成/, '界面与 Hook 拿到的原因必须是总结失败');
assert.equal(taskOutcome({ ...summaryFailed, budgetExhausted: false }).incomplete, true, '总结失败不依赖预算标记才判未完成');
assert.equal(projectTaskCompletion(summaryFailed, summaryFailed.toolCalls, summaryFailed.verification).status, 'err', '总结失败不得投影为 done');
assert.deepEqual(hookEvents.splice(0), ['task_error'], '总结失败不得触发完成自动化');
assert.equal(taskInterruption(summaryFailed), 'summary-failed', '真实 runAgent 最终总结失败投影为显式恢复原因');
assert.equal(taskFollowupPrompt('task-resume', taskInterruption(summaryFailed)), SUMMARY_CONTINUE_PROMPT);
calls = 0;
globalThis.fetch = async () => {
  calls++;
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta('上一轮已完成一次工具操作；这是补充说明。') }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
};
const summaryRecovered = await runAgent(SUMMARY_CONTINUE_PROMPT, {
  ...tracedOptions, maxIterations: 1, sessionId: 'summary-failure', workspacePath: 'D:/test',
  continuationState: summaryFailed.continuationState,
});
assert.equal(calls, 1, '补充说明只发起一轮显式用户请求');
assert.equal(summaryRecovered.toolCalls, 0, '补充说明不重跑原工具');
assert.equal(summaryRecovered.summaryFailure, undefined);
assert.equal(summaryRecovered.continuationState?.taskId, summaryFailed.continuationState?.taskId);
assert.equal(taskOutcome(summaryRecovered).reason?.includes('最终总结未生成'), false,
  '成功说明清除总结失败本身，但保留独立交付义务');
assert.equal(summaryRecovered.delivery.required, false, '只补充说明不能新建文件交付义务');
assert.equal(taskOutcome(summaryRecovered).label, '已完成', '没有原交付义务的总结恢复可以正常结束');
assert.equal(taskOutcome(summaryRecovered).reason?.includes('最终总结未生成'), false,
  '成功补充说明消除总结失败原因');
assert.equal(projectTaskCompletion(summaryRecovered, 0, summaryRecovered.verification).status, 'done',
  '仅补充总结且无原始交付义务时可以结束');
assert.deepEqual(hookEvents.splice(0), ['task_complete'], '没有未解决的原义务时触发完成Hook');

// 计划模式执行阶段同样要透传总结失败：runPlanMode 显式映射，不能因审批通过就报完成。
calls = 0;
globalThis.fetch = async () => {
  calls++;
  if (calls === 1) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta('```plan\n{"summary":"修复缺陷","steps":["读取代码","修改文件"]}\n```') }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  }
  if (calls === 2) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta('```tool\n{"name":"get_cwd","arguments":{}}\n```') }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  }
  return new Response('summary unavailable', { status: 400 });
};
const planSummaryFailed = await runAgent('先给计划再执行', {
  ...tracedOptions, mode: 'plan', maxIterations: 1,
  onPlanReady: async () => ({ kind: 'approve' }),
});
assert.equal(planSummaryFailed.planApproved, true, '计划已批准并进入执行阶段');
assert.match(planSummaryFailed.summaryFailure ?? '', /API_400/, '计划模式的总结失败必须经 runPlanMode 透传');
assert.equal(taskInterruption(planSummaryFailed), 'summary-failed', '已批准计划的总结失败也给出恢复入口');
assert.equal(taskFollowupPrompt('task-resume', taskInterruption(planSummaryFailed)), SUMMARY_CONTINUE_PROMPT);
assert.equal(taskOutcome(planSummaryFailed).incomplete, true);
assert.equal(taskOutcome(planSummaryFailed).label, '总结未生成');
assert.equal(projectTaskCompletion(planSummaryFailed, planSummaryFailed.toolCalls, planSummaryFailed.verification).status, 'err');
assert.deepEqual(hookEvents.splice(0), ['task_error'], '计划模式总结失败不得触发完成自动化');
