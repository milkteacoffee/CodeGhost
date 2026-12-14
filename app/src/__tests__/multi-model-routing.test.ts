import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { planningHandoff } from '../api/planningHandoff';
import { taskOutcome } from '../api/taskOutcome';
import { createPersistentKvFixture } from './persistent-kv-fixture';

assert.equal(planningHandoff([]), '');
const handoff = planningHandoff([
  { role: 'system', content: '不应被复制的系统指令' },
  { role: 'user', content: '<tool_results>src/login.ts 使用 session cookie</tool_results>' },
]);
assert.match(handoff, /src\/login.ts/);
assert.match(handoff, /低可信/);
assert(!handoff.includes('不应被复制的系统指令'));
const bounded = planningHandoff(Array.from({ length: 100 }, () => ({ role: 'user' as const, content: 'x'.repeat(10000) })));
assert(bounded.length < 17000, '调研交接具有独立大小上限');

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: async (command: string, args: { providerId?: string }) => command === 'get_api_key' && args.providerId ? `key-${args.providerId}` : null } },
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const requests: Array<{ url: string; body: Record<string, any> }> = [];
(globalThis as any).fetch = async (input: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body || '{}')) as Record<string, any>;
  requests.push({ url: input, body });
  const text = requests.length === 1
    ? '实施蓝图：先确认边界，再修改核心模块，最后运行测试。'
    : '已按架构蓝图完成执行。';
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

const config = await import('../api/providerConfig');
config.saveProviderOverride('qwen', { enabled: true, models: ['qwen-flagship'], flagshipModel: 'qwen-flagship' });
config.saveProviderOverride('deepseek', { enabled: true, models: ['deepseek-economy'], flagshipModel: 'deepseek-economy' });
config.saveModelRoutingConfig({
  failoverEnabled: false,
  providerOrder: ['qwen', 'deepseek'],
  modelOrder: { qwen: ['qwen-flagship'], deepseek: ['deepseek-economy'] },
  strategy: 'architect-executor',
  architect: { providerId: 'qwen', model: 'qwen-flagship' },
  executor: { providerId: 'deepseek', model: 'deepseek-economy' },
});

const events: string[] = [];
const { runAgent } = await import('../api/agent');
const result = await runAgent('只分析带测试的登录模块实施方案，不要修改任何文件', {
  providerId: 'qwen',
  model: 'qwen-flagship',
  apiKey: 'key-qwen',
  mode: 'autoedit',
  maxIterations: 1,
  onModelRoute: event => events.push(`${event.phase}:${event.status}:${event.providerId}:${event.model}`),
});

assert.equal(requests.length, 2, '自动路由应分别调用架构模型和执行模型');
assert.match(requests[0].url, /dashscope/);
assert.equal(requests[0].body.model, 'qwen-flagship');
assert.equal(Boolean(requests[0].body.tools), false, '架构阶段不得获得工具调用能力');
assert.match(JSON.stringify(requests[0].body.messages), /只负责分析需求/);
assert.match(requests[1].url, /deepseek/);
assert.equal(requests[1].body.model, 'deepseek-economy');
assert.match(JSON.stringify(requests[1].body.messages), /architecture_brief/);
assert.match(JSON.stringify(requests[1].body.messages), /实施蓝图/);
assert.equal(result.providerId, 'deepseek');
assert.equal(result.model, 'deepseek-economy');
assert.equal(result.switched, true);
assert.deepEqual(result.usageByRoute.map(item => `${item.phase}:${item.providerId}:${item.model}`), [
  'architect:qwen:qwen-flagship',
  'executor:deepseek:deepseek-economy',
], '用量必须按架构与执行阶段的实际模型分别归集');
assert.deepEqual(events, [
  'architect:started:qwen:qwen-flagship',
  'architect:completed:qwen:qwen-flagship',
  'executor:started:deepseek:deepseek-economy',
  'executor:completed:deepseek:deepseek-economy',
]);

console.log('旗舰模型规划、经济模型执行与路由可观测性测试通过');

requests.length = 0;
for (const model of ['manual-first', 'manual-second']) {
  const selected = await runAgent('使用输入框选定模型处理本轮', {
    providerId: 'qwen', model, apiKey: 'key-qwen', mode: 'autoedit',
    maxIterations: 1, useSelectedModel: true,
  });
  assert.equal(selected.model, model, '手动选模不得被已保存的架构/执行模型覆盖');
}
assert.deepEqual(requests.map(request => request.body.model), ['manual-first', 'manual-second']);
assert.equal(config.getModelRoutingConfig().strategy, 'architect-executor', '单轮手动覆盖不破坏已保存分工');
requests.length = 0;
await runAgent('先规划，等我确认', {
  providerId: 'qwen', model: 'manual-plan', apiKey: 'key-qwen', mode: 'plan', useSelectedModel: true,
  maxIterations: 1, onPlanReady: async () => ({ kind: 'reject' }),
});
assert(requests.length > 0 && requests.every(request => request.body.model === 'manual-plan'), '计划模式也遵守手动选择');
console.log('PASS 连续手动选模、计划模式覆盖和分工配置保留');

const nativeCalls: string[] = [];
const researchWorkspaces: unknown[] = [];
(globalThis as any).window.__TAURI_INTERNALS__ = { invoke: createPersistentKvFixture(async (command: string, args?: Record<string, unknown>) => {
  // Trace策略读取属于请求元数据，不是计划步骤的项目文件/命令操作。
  if (command === 'model_trace_policy') return { mode: 'off', retentionDays: 30 };
  nativeCalls.push(command);
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') researchWorkspaces.push(args?.workspacePath);
  if (command === 'read_file') return { success: true, data: 'export const loginTransport = "session-cookie";' };
  throw new Error(`不允许的原生命令：${command}`);
}) };
function installPlanStream() {
  requests.length = 0;
  (globalThis as any).fetch = async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url: input, body });
    const reply = requests.length === 1
      ? '```tool\n{"name":"read_file","arguments":{"path":"src/login.ts"}}\n```'
      : requests.length === 2
        ? '```plan\n{"summary":"保留现有会话协议","steps":["核对登录接口","补充测试"]}\n```'
        : '已核对批准计划。';
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(reply) }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
}
installPlanStream();
const planned = await runAgent('按计划检查登录模块', {
  providerId: 'qwen', model: 'qwen-flagship', apiKey: 'key-qwen', mode: 'plan',
  workspacePath: 'D:/projects/task-origin',
  onPlanReady: async () => ({ kind: 'approve' }),
});
assert.equal(planned.planApproved, true, JSON.stringify(planned));
assert.equal(planned.planIncomplete, true, '未报告步骤完成不能由最终回复自动填满');
assert.equal(taskOutcome(planned).incomplete, true);
assert.equal(requests.length, 5, '未完成计划最多补充两轮推进要求');
assert.equal(requests[2].body.model, 'deepseek-economy');
assert.match(JSON.stringify(requests[2].body.messages), /session-cookie/, '真实工具结果必须交接到执行模型请求');
assert.match(JSON.stringify(requests[2].body.messages), /保留现有会话协议/, '批准的计划摘要不得丢失');
assert(nativeCalls.includes('read_file'), '通过原生工具桥执行调研读取');
assert.deepEqual(researchWorkspaces, ['D:/projects/task-origin'], '计划调研必须绑定任务发起工作区');

installPlanStream();
const cancelled = await runAgent('按计划检查登录模块', {
  providerId: 'qwen', model: 'qwen-flagship', apiKey: 'key-qwen', mode: 'plan',
  onPlanReady: async () => ({ kind: 'reject' }),
});
assert.equal(cancelled.planRejected, true);
assert.equal(requests.length, 2, '拒绝计划后不产生执行模型请求');
assert(requests.every(request => request.body.model === 'qwen-flagship'));
console.log('计划审批与跨模型调研交接请求链测试通过');

for (const response of [
  () => new Response('服务配置错误', { status: 401 }),
  () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
]) {
  (await import('../api/providerConfig')).resetProviderFailure('qwen');
  const attemptedModels: string[] = [];
  const routeStates: string[] = [];
  (globalThis as any).fetch = async (_input: string, init: RequestInit) => {
    attemptedModels.push(JSON.parse(String(init.body)).model);
    return response();
  };
  await assert.rejects(runAgent('必须先完成架构设计', {
    providerId: 'qwen', model: 'qwen-flagship', apiKey: 'key-qwen', mode: 'autoedit',
    onModelRoute: event => routeStates.push(`${event.phase}:${event.status}`),
  }));
  assert.deepEqual(attemptedModels, ['qwen-flagship'], '架构失败或空回复后不得静默启动经济模型');
  assert.deepEqual(routeStates, ['architect:started', 'architect:failed']);
}
console.log('架构阶段失败与空回复阻断测试通过');

for (const finishAll of [false, true]) {
  (await import('../api/providerConfig')).resetProviderFailure('qwen');
  requests.length = 0;
  const progressEvents: string[] = [];
  const toolResults: Array<{ name: string; success: boolean }> = [];
  const routeStates: string[] = [];
  const nativeBefore = nativeCalls.length;
  let approvedRecord: import('../data/types').PlanBlock | undefined;
  (globalThis as any).fetch = async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url: input, body });
    const count = requests.length;
    const update = (stepId: string, evidence?: string) => ({ name: 'update_plan_step', arguments: { stepId, status: 'done', evidence, planId: approvedRecord?.planId, runId: approvedRecord?.runId, attemptId: approvedRecord?.attemptId } });
    const firstStep = approvedRecord?.steps[0]?.id || 'unavailable';
    const calls = [update('step-99', '无效 ID'), update(firstStep), update(firstStep, '已核对接口'), update(firstStep, '重复核对')];
    if (finishAll) calls.push(update(approvedRecord?.steps[1]?.id || 'unavailable', '已核对测试需求'));
    const text = count === 1
      ? '```plan\n{"summary":"只读核对","steps":["核对接口","核对测试需求"]}\n```'
      : count === 2 ? calls.map(call => '```tool\n' + JSON.stringify(call) + '\n```').join('\n')
      : '核对结束。';
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const tracked = await runAgent('按批准计划只读核对', {
    providerId: 'qwen', model: 'qwen-flagship', apiKey: 'key-qwen', mode: 'plan',
    onPlanReady: async draft => { approvedRecord = draft.record; return { kind: 'approve' }; },
    onPlanStep: (index, status) => progressEvents.push(`${index}:${status}`),
    onToolCall: (call, result) => toolResults.push({ name: call.name, success: result.success }),
    onModelRoute: event => routeStates.push(`${event.phase}:${event.status}`),
  });
  assert.equal(tracked.planIncomplete, true, '只有模型自报，所有分项仍缺独立验收');
  assert.equal(taskOutcome(tracked).incomplete, true);
  assert.equal(routeStates.at(-1), 'executor:failed');
  assert.deepEqual(progressEvents, finishAll ? ['0:doing', '0:doing', '1:doing'] : ['0:doing', '0:doing']);
  assert.deepEqual(toolResults.map(result => result.success), finishAll ? [false, false, false, false, false] : [false, false, false, false], '报告已保存但没有独立验收，工具应返回未通过而非成功');
  assert.equal(nativeCalls.length, nativeBefore, `进度报告不执行原生操作：${nativeCalls.slice(nativeBefore).join(',')}`);
  assert(requests[1].body.tools.some((tool: any) => tool.function.name === 'update_plan_step'), '执行请求携带进度工具 Schema');
  assert.match(JSON.stringify(requests[2].body.messages), /模型报告，非独立验收/, '报告来源写回模型工具上下文');
}
console.log('显式计划步骤、无效报告和遗漏步骤请求链测试通过');

for (const mode of ['autoedit', 'plan'] as const) {
  config.resetProviderFailure('qwen');
  const explicitRequests: any[] = [];
  const explicitRoutes: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    explicitRequests.push(body);
    const text = mode === 'plan' && explicitRequests.length === 1
      ? '```plan\n{"summary":"检查选择","steps":["核对当前模型"]}\n```'
      : '当前模型检查结束。';
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text), finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  };
  const explicit = await runAgent('检查当前模型', {
    providerId: 'qwen', model: 'user-selected-new', apiKey: 'fixture', useSelectedModel: true,
    mode, maxIterations: 1, onPlanReady: async () => ({ kind: 'approve' }),
    onModelRoute: event => explicitRoutes.push(event.model),
  });
  assert.ok(explicitRequests.length > 0);
  assert.ok(explicitRequests.every(request => request.model === 'user-selected-new'), `${mode}: 手动选择不能被已保存的架构/执行路由覆盖`);
  assert.equal(explicit.model, 'user-selected-new');
  assert.deepEqual(explicitRoutes, [], '显式选模不启动旧架构/执行模型');
}
console.log('PASS 手动选模优先于自动分工：直接执行与计划审批两条请求链');
