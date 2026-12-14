import assert from 'node:assert/strict';
import { dispatchReadOnlySubAgents, parseSubAgentTasks, restrictSubAgentOptions, SUB_AGENT_READ_TOOLS } from '../src/api/subAgentDispatch.ts';

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
const invoked = [];
let failRead = false;
const invoke = async (command) => {
  invoked.push(command);
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') {
    if (failRead) throw new Error('ENOENT: synthetic missing file');
    return { success: true, data: 'export const evidence = true;' };
  }
  return command === 'get_api_key' ? 'offline-test-key' : null;
};
globalThis.window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
globalThis.fetch = () => { throw new Error('禁止真实联网'); };
const { runAgent } = await import('../src/api/agent.ts');
const { taskOutcome } = await import('../src/api/taskOutcome.ts');
const { runHooks } = await import('../src/api/hooks.ts');
const { getAgentSettings } = await import('../src/api/agentSettings.ts');
const base = { providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'offline-test-key', workspacePath: 'D:/repo/shared', maxIterations: 4 };
const fake = { text: '只读证据', thinking: '', providerId: base.providerId, model: base.model, usage: { inputTokens: 7, outputTokens: 3 }, usageByRoute: [], contextTokens: 7, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
const task = id => ({ id, title: id, instruction: `研究${id}` });
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve: (...args) => resolve(...args) }; };

assert.throws(() => restrictSubAgentOptions({ ...base, allowedTools: ['write_file'] }), /未授权/);
const restricted = restrictSubAgentOptions({ ...base, allowedTools: ['read_file', 'write_file'], mode: 'fullauto', maxIterations: 200, userContent: '父消息', retryPlan: {} });
assert.deepEqual(restricted.allowedTools, ['read_file']);
assert.equal(restricted.maxIterations, 8);
assert.equal(restricted.retryPlan, undefined);
assert.equal(restricted.userContent, undefined);
for (const value of [[], Array.from({ length: 13 }, (_, i) => task(String(i))), [{ ...task('a'), workspacePath: 'D:/outside' }], [{ ...task('a'), allowedTools: ['exec_command'] }], [{ ...task('a'), instruction: 'x'.repeat(8001) }]]) assert.throws(() => parseSubAgentTasks(value, base.workspacePath));
await assert.rejects(() => dispatchReadOnlySubAgents([task('a')], { ...base, readOnlySubAgent: true, subAgentDepth: 2 }), /深度/);
console.log('PASS 参数校验、父授权取交集、预算收紧、递归拒绝');

const allStarted = deferred(); const gate = deferred(); let started = 0;
const parallel = dispatchReadOnlySubAgents([task('a'), task('b'), task('c')], base, async (_instruction, options) => {
  assert.equal(options.readOnlySubAgent, true);
  assert.equal(options.workspacePath, base.workspacePath);
  assert.deepEqual(options.allowedTools, [...SUB_AGENT_READ_TOOLS, 'dispatch_subagents']);
  if (++started === 3) allStarted.resolve();
  await gate.promise;
  return fake;
});
await allStarted.promise;
assert.equal(started, 3, '同工作区只读任务实际并发'); gate.resolve();
assert.equal((await parallel).toolResult.success, true);
const failures = await dispatchReadOnlySubAgents([task('a'), { ...task('b'), dependsOn: ['a'] }], base, async () => ({ ...fake, budgetExhausted: true }));
assert.deepEqual(failures.tasks.map(x => x.status), ['failed', 'blocked']);
assert.equal(failures.toolResult.success, false);
console.log('PASS 同工作区三任务真实重叠、依赖失败回传');

let hookCommands = 0;
const hooks = await runHooks({ ...getAgentSettings(), hooksEnabled: true, hooks: [{ id: 'guard', name: 'guard', enabled: true, event: 'task_start', command: 'write something', failurePolicy: 'continue', timeoutSeconds: 2 }] }, 'task_start', { readOnlySubAgent: true }, async () => { hookCommands++; return {}; });
assert.equal(hookCommands, 0);
assert.equal(hooks[0].blocking, true);
console.log('PASS 只读子任务禁止命令Hook，不静默跳过安全策略');

const controller = new AbortController(); const cancelStarted = deferred();
const cancellation = dispatchReadOnlySubAgents([task('a')], { ...base, signal: controller.signal }, async (_instruction, options) => {
  cancelStarted.resolve();
  await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
  return fake;
});
await cancelStarted.promise; controller.abort(); assert.equal((await cancellation).tasks[0].status, 'cancelled');
console.log('PASS 父级取消贯穿子任务，晚到成功不吞掉取消');

function stream(content, calls = []) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content, ...(calls.length ? { tool_calls: calls.map((call, index) => ({ index, id: `c${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) } }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
let parentRequests = 0; let childRequests = 0; const toolEvents = [];
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  const child = body.messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'));
  if (child) {
    childRequests++;
    const names = body.tools.map(tool => tool.function.name);
    assert(names.every(name => SUB_AGENT_READ_TOOLS.includes(name) || name === 'dispatch_subagents'));
    assert(names.includes('dispatch_subagents'));
    const system = body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    const contract = [...system.matchAll(/<subagent_execution_contract>\n([^\n]+)\n<\/subagent_execution_contract>/g)].at(-1);
    assert.ok(contract, '实际子模型请求必须含当前权限和工作区合同，而非仅继承父级通用工具指令');
    const context = JSON.parse(contract[1]);
    assert.deepEqual(context.allowedTools, names);
    assert.equal(context.readOnly, true);
    assert.equal(context.workspacePath, base.workspacePath);
    assert.equal(context.maxIterations, base.maxIterations);
    if (!body.messages.some(message => message.role === 'tool')) {
      return stream('', [{ name: 'read_file', arguments: { path: 'src/example.ts' } }]);
    }
    return stream('证据：src/example.ts:1（离线模型夹具）');
  }
  parentRequests++;
  if (parentRequests === 1) {
    assert(body.tools.some(tool => tool.function.name === 'dispatch_subagents'));
    return stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [task('a'), task('b')] } }]);
  }
  assert(JSON.stringify(body.messages).includes('src/example.ts:1'));
  return stream('已回收两个子任务结果。');
};
const productionUpdates = [];
const production = await runAgent('分别检查两个模块', { ...base, onSubAgentUpdate: (batch, item) => productionUpdates.push([batch, item.id, item.status]), onToolCall: (call, result) => toolEvents.push({ call, result }) });
assert.equal(productionUpdates.filter(item => item[2] === 'completed').length, 2, `生产入口必须传递每个子任务状态：${JSON.stringify(productionUpdates)} ${JSON.stringify(toolEvents)}`);
assert.equal(productionUpdates.filter(item => item[2] === 'pending').length, 2);
assert.equal(parentRequests, 2); assert.equal(childRequests, 4);
assert.equal(toolEvents[0].call.name, 'dispatch_subagents');
assert.equal(toolEvents[0].result.success, true);
assert.equal(production.usage.inputTokens, 42);
assert.equal(production.usage.outputTokens, 18);
assert.equal(production.usageByRoute.reduce((sum, route) => sum + route.inputTokens, 0), 42);
assert.equal(production.mutated, false);
assert.equal(taskOutcome(production).incomplete, false);
console.log('PASS 生产runAgent原生工具分发→子模型执行→结果回灌→费用合并（离线SSE）');

for (const scenario of ['text-only', 'failed-read', 'successful-read']) {
  failRead = scenario === 'failed-read';
  let rootRequests = 0;
  const states = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const child = body.messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'));
    if (child) {
      if (scenario !== 'text-only' && !body.messages.some(message => message.role === 'tool')) {
        return stream('', [{ name: 'read_file', arguments: { path: 'src/example.ts' } }]);
      }
      return stream('模型声称全部完成');
    }
    return ++rootRequests === 1
      ? stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [task('root'), { ...task('dependent'), depends_on: ['root'] }] } }])
      : stream('父模型声称完成');
  };
  const observed = await runAgent('验证依赖证据', { ...base, onSubAgentUpdate: (_batch, task) => states.push(task) });
  const expected = scenario === 'successful-read' ? 'completed' : 'failed';
  assert.equal(states.findLast(item => item.id === 'root').status, expected);
  assert.equal(states.findLast(item => item.id === 'dependent').status, expected === 'completed' ? 'completed' : 'blocked');
  const root = states.findLast(item => item.id === 'root').result;
  assert.equal(root.successfulToolCalls, scenario === 'successful-read' ? 1 : 0);
  assert.equal(taskOutcome(observed).incomplete, scenario !== 'successful-read');
}
failRead = false;
console.log('PASS 生产分发零调用/全失败读取阻断依赖，成功读取允许完成');

const { saveModelRoutingConfig, getModelRoutingConfig } = await import('../src/api/providerConfig.ts');
saveModelRoutingConfig({ ...getModelRoutingConfig(), strategy: 'architect-executor', architect: { providerId: 'deepseek', model: 'large' }, executor: { providerId: 'deepseek', model: 'large' }, cheapModel: { providerId: 'deepseek', model: 'cheap-test' } });
let cheapRequests = 0;
globalThis.fetch = async (_url, init) => { assert.equal(JSON.parse(init.body).model, 'cheap-test'); cheapRequests++; return stream('廉价模型只读结果'); };
await runAgent('只读检查', { ...base, readOnlySubAgent: true });
assert.equal(cheapRequests, 1, '子任务不执行架构阶段，强制用户选定廉价模型');
saveModelRoutingConfig({ ...getModelRoutingConfig(), strategy: 'standard', architect: undefined, executor: undefined, cheapModel: undefined });
const ordered = [];
const chain = await dispatchReadOnlySubAgents([task('a'), { ...task('b'), depends_on: ['a'] }, { ...task('c'), depends_on: ['b'] }], base, async instruction => { ordered.push(instruction[2]); return fake; });
assert.deepEqual(chain.tasks.map(item => item.status), ['completed', 'completed', 'completed']);
assert.deepEqual(ordered, ['a', 'b', 'c']);
for (const invalid of [[task('a'), task('a')], [{ ...task('a'), depends_on: ['missing'] }], [{ ...task('a'), depends_on: ['b'] }, { ...task('b'), depends_on: ['a'] }]]) await assert.rejects(() => dispatchReadOnlySubAgents(invalid, base, async () => fake));
const six = await dispatchReadOnlySubAgents(Array.from({ length: 6 }, (_, i) => task(String(i))), base, async () => fake);
assert.equal(six.tasks.filter(item => item.status === 'completed').length, 6);
console.log('PASS 廉价路由、六项边界、snake_case依赖链和坏任务图拒绝');

let attempts = 0;
const blockedResults = [];
invoked.length = 0;
globalThis.fetch = async () => ++attempts === 1
  ? stream('', [{ name: 'write_file', arguments: { path: 'bad.txt', content: 'bad' } }, { name: 'dispatch_subagents', arguments: { tasks: [task('nested')] } }, { name: 'mcp_call_tool', arguments: {} }, { name: 'exec_command', arguments: { cmd: 'bad' } }])
  : stream('越权调用被拦截');
await runAgent('尝试越权', { ...base, readOnlySubAgent: true, subAgentDepth: 1, mode: 'fullauto', allowedTools: ['read_file', 'write_file', 'dispatch_subagents', 'mcp_call_tool', 'exec_command'], onToolCall: (_call, result) => blockedResults.push(result) });
assert.equal(blockedResults.length, 4); assert(blockedResults.every(result => !result.success));
assert(!invoked.some(command => /write_file|exec_command|mcp_call/.test(command)));
console.log('PASS 运行入口再次强制白名单，伪造调用无法写入/执行命令/MCP/递归');

parentRequests = 0;
// 熔断是全局持久状态：上面用例制造的真实供应商失败会把该接入点打进冷却期，
// 让后续本应成功的用例拿到 PROVIDER_COOLDOWN。用官方的失败重置入口复原，
// 否则这会是一条依赖执行顺序的隐藏耦合（此前该脚本确实在这里挂过）。
const { resetProviderFailure } = await import('../src/api/providerConfig.ts');
resetProviderFailure(base.providerId);
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  if (body.messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'))) throw new Error('离线供应商失败');
  return ++parentRequests === 1 ? stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [task('fails')] } }]) : stream('模型误报全部完成');
};
const incomplete = await runAgent('分发失败场景', base);
assert.equal(incomplete.planIncomplete, true);
assert.equal(taskOutcome(incomplete).incomplete, true);
console.log('PASS 子任务失败不能被主模型总结洗成成功');

let batches = 0; let boundedChildren = 0; const batchResults = [];
// 同理复原健康度：熔断是全局持久状态，不重置会让本用例拿到 PROVIDER_COOLDOWN。
resetProviderFailure(base.providerId);
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  if (body.messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'))) { boundedChildren++; return stream('调研结果'); }
  if (++batches <= 5) return stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [task(`a${batches}`), task(`b${batches}`), task(`c${batches}`)] } }]);
  return stream('结束');
};
const bounded = await runAgent('有界分发', { ...base, maxIterations: 6, onToolCall: (_call, result) => batchResults.push(result) });
assert.equal(boundedChildren, 12);
assert.equal(batchResults[4].success, false);
assert.match(batchResults[4].error, /最多分发12/);
assert.equal(taskOutcome(bounded).incomplete, true);
console.log('PASS 主任务累计十二项上限，第五批拒绝且不漏计失败');

const { createActivityStore } = await import('../src/api/agentActivity.ts');
const { restoreActivity } = await import('../src/api/activityPersistence.ts');
let time = 1000;
const activityStore = createActivityStore(() => ++time);
const handle = activityStore.begin('work:one', base.workspacePath);
const updates = [];
const observed = await dispatchReadOnlySubAgents([task('same'), { ...task('dependent'), dependsOn: ['same'] }], {
  ...base, onSubAgentUpdate: (batch, item) => { updates.push([batch, item.id, item.status, item.stage]); handle.subAgentUpdated(batch, item); },
}, async () => fake);
assert.equal(observed.toolResult.success, true);
// 工厂解析出实际模型后会再发布一次运行态，生命周期和模型更新均必须送达。
assert.deepEqual(updates.filter(item => item[1] === 'same').map(item => item[2]), ['pending', 'running', 'running', 'running', 'completed']);
assert.equal(updates.filter(item => item[1] === 'same').at(-1)[3], 'complete');
assert.deepEqual(observed.tasks[0].modelRoute, { providerId: fake.providerId, model: fake.model });
assert.equal(new Set(updates.map(item => item[0])).size, 1);
assert.equal(activityStore.get('work:one').entries.filter(item => item.kind === 'subagent').length, 2);
handle.subAgentUpdated('new-batch', { ...task('same'), status: 'pending' });
handle.subAgentUpdated('new-batch', { ...task('same'), status: 'running' });
handle.subAgentUpdated('new-batch', { ...task('same'), status: 'pending' });
assert.equal(activityStore.get('work:one').entries.at(-1).status, 'running');
handle.subAgentUpdated('new-batch', { ...task('same'), status: 'failed', error: 'secret-provider-key-do-not-store' });
handle.subAgentUpdated('new-batch', { ...task('same'), status: 'completed' });
assert.equal(activityStore.get('work:one').entries.at(-1).status, 'failed');
assert(!JSON.stringify(activityStore.get('work:one')).includes('secret-provider-key'));
handle.subAgentUpdated('pending-batch', { ...task('waiting'), status: 'pending' });
const restored = restoreActivity(activityStore.get('work:one'));
assert.equal(restored.entries.at(-1).status, 'interrupted');
assert.equal(restored.entries.at(-1).finishedAt, undefined);
assert.equal(restored.entries.at(-1).kind, 'subagent');
handle.finish('stopped', '停止');
assert.equal(activityStore.get('work:one').entries.at(-2).status, 'interrupted');
const snapshot = JSON.stringify(activityStore.get('work:one'));
handle.subAgentUpdated('late', { ...task('late'), status: 'completed' });
assert.equal(JSON.stringify(activityStore.get('work:one')), snapshot);
const newHandle = activityStore.begin('work:one', base.workspacePath);
handle.subAgentUpdated('stale', { ...task('stale'), status: 'running' });
assert.equal(activityStore.get('work:one').entries.length, 1);
const otherHandle = activityStore.begin('work:two', base.workspacePath);
newHandle.subAgentUpdated('one', { ...task('one'), status: 'running' });
assert.equal(activityStore.get('work:two').entries.length, 1);
otherHandle.finish('done', '结束');
await dispatchReadOnlySubAgents([task('observer')], { ...base, onSubAgentUpdate: () => { throw Error('UI error'); } }, async () => fake);
console.log('PASS 实时状态、跨批次身份、终态防回退、会话隔离、停止迟到事件、只恢复记录及隐私边界');
