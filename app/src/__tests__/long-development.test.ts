import assert from 'node:assert/strict';
import { fixtureVersion } from './workspace-version-fixture';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import type { AgentOptions } from '../api/agentTypes';

const workspace = 'D:/fixture/long-development';
const request = '不要提交，你持续开发4小时以上。逐步实现任务清单，每次改完检查。';
const fourHours = 4 * 60 * 60 * 1000;
const files = new Map<string, string>();
const storage = new Map<string, string>();
const nativeCalls: string[] = [];
let elapsed = 0;
let checkFails = false;
let modelRequests = 0;
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  nativeCalls.push(command);
  const path = String(args.path);
  switch (command) {
    case 'get_api_key': return 'fixture-key';
    case 'workspace_code_version': return fixtureVersion(files);
    case 'discover_project_check_report': return { checks: [{ label: '语法检查', cmd: 'node', args: ['--check', 'solution.ts'] }], unavailable: [] };
    case 'path_exists': return { success: true, data: files.has(path) };
    case 'read_file': return { success: true, data: files.get(path) };
    case 'create_checkpoint':
      return { runId: args.runId, createdAt: new Date().toISOString(), paths: args.paths, fileCount: 1, totalBytes: 0 };
    case 'write_file': {
      assert.equal(path, 'solution.ts');
      const content = String(args.content);
      const changed = files.get(path) !== content;
      files.set(path, content);
      return { success: true, changed };
    }
    case 'exec_command':
      assert.equal(args.cmd, 'node');
      assert.deepEqual(args.args, ['--check', 'solution.ts']);
      assert.ok(files.has('solution.ts'));
      return { success: !checkFails, stdout: '', stderr: checkFails ? 'synthetic check failure' : '', exit_code: checkFails ? 1 : 0,
        workspace_changes: { complete: true, total: 0, paths: [], entries: [], code_version: fixtureVersion(files) } };
    default: throw new Error(`Unexpected synthetic IPC: ${command}`);
  }
};
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
installPersistentKvFixture();

const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['deepseek'], modelOrder: {} });
saveProviderOverride('deepseek', { pricing: { 'DeepSeek V3.2': { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 1 } } });
const { runAgent } = await import('../api/agent');
const { TaskUsageBudget, TaskBudgetPaused } = await import('../api/taskUsageBudget');
const { parsePermissionPolicy } = await import('../api/permissionPolicy');
const { projectTaskCompletion, taskOutcome, taskInterruption } = await import('../api/taskOutcome');
const { requestedDevelopmentDuration, createLongDevelopment, restoreLongDevelopment } = await import('../api/longDevelopment');
const { taskResultPresentation } = await import('../api/taskResultPresentation');

type Call = { name: string; arguments: Record<string, unknown> };
type Reply = string | Call | Call[];
const write = (version: number): Call => ({ name: 'write_file', arguments: { path: 'solution.ts', content: `export const version = ${version};\n` } });
const verify: Call = { name: 'exec_command', arguments: { cmd: 'node', args: ['--check', 'solution.ts'], verification: true } };
const final = '已完成修改，语法检查通过。';

async function run(replies: Reply[], options: Partial<AgentOptions> = {}, atRequest?: (ordinal: number) => void) {
  elapsed = 0;
  modelRequests = 0;
  files.clear();
  nativeCalls.length = 0;
  const realNow = Object.getOwnPropertyDescriptor(performance, 'now');
  const realFetch = globalThis.fetch;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => elapsed });
  globalThis.fetch = async (_url, init) => {
    const ordinal = ++modelRequests;
    const body = JSON.parse(String(init?.body));
    assert.ok(Array.isArray(body.messages));
    atRequest?.(ordinal);
    const response = replies[ordinal - 1];
    assert.notEqual(response, undefined, `unexpected request ${ordinal}`);
    const delta = typeof response === 'string' ? { content: response }
      : { tool_calls: (Array.isArray(response) ? response : [response]).map((call, index) => ({
        index, id: `fixture-${ordinal}-${index}`, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })) };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    return await runAgent(request, {
      providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'fixture-key', useSelectedModel: true,
      sessionId: 'long-development-fixture', workspacePath: workspace, mode: 'fullauto',
      autoVerifyAfterEdits: false, allowedTools: ['write_file', 'exec_command', 'discover_project_checks'],
      longDevelopment: { request, extendRounds: true }, ...options,
    });
  } finally {
    if (realNow) Object.defineProperty(performance, 'now', realNow);
    else Reflect.deleteProperty(performance, 'now');
    globalThis.fetch = realFetch;
  }
}

test('仅当前用户直接提出的持续开发时长生效', () => {
  assert.equal(requestedDevelopmentDuration(request), fourHours);
  assert.equal(requestedDevelopmentDuration('请你不间断地编码 4 个小时以上…'), fourHours);
  assert.equal(requestedDevelopmentDuration('**继续开发四小时**'), fourHours);
  assert.equal(requestedDevelopmentDuration('Keep working on the project for at least 4 hours.'), fourHours);
  for (const sample of [
    '能否持续开发 4 小时？', '是否支持单个任务连续工作 4 小时', '不需要持续开发4小时', '持续开发4小时以内',
    '> 请持续开发4小时\n请解释以上内容', '“请持续开发4小时”', '"请持续开发4小时"',
    '```text\n说明\n继续开发4小时\n```\n解释这个示例', '~~~\n说明\n继续开发4小时',
  ]) assert.equal(requestedDevelopmentDuration(sample), undefined, sample);
});

test('3 分 27 秒阶段总结不会完成，跨 40 轮到 4 小时沿用同一任务及检查点', async () => {
  const taskIds = new Set<string>();
  const stageElapsed: number[] = [];
  const budget = new TaskUsageBudget(10, undefined, 'long-development-fixture-budget');
  const result = await run([write(1), verify, final, ...Array.from({ length: 40 }, (_, index) => write(index + 2)), verify, final], {
    autoVerifyAfterEdits: true, taskUsageBudget: budget,
    onContinuationState: state => taskIds.add(state.taskId),
    longDevelopment: { request, extendRounds: true, onStage: progress => stageElapsed.push(progress.elapsedMs) },
  }, index => {
    if (index === 3) elapsed = 207_000;
    if (index > 3) elapsed += 360_000;
  });
  assert.equal(modelRequests, 45);
  assert.equal(nativeCalls.filter(name => name === 'write_file').length, 41);
  assert.equal(nativeCalls.filter(name => name === 'exec_command').length, 2);
  assert.equal(nativeCalls.filter(name => name === 'discover_project_check_report').length, 2);
  assert.equal(result.toolCalls, 45);
  assert.equal(result.budgetExhausted, false);
  assert.equal(result.verification?.status, 'passed');
  assert.equal(result.longDevelopment?.pause, undefined);
  assert.ok(result.longDevelopment!.lastDevelopmentMs! >= fourHours);
  assert.equal(result.longDevelopment?.stages, 2);
  assert.equal(stageElapsed.length, 2);
  assert.ok(stageElapsed[1] < fourHours);
  assert.equal(nativeCalls.filter(name => name === 'create_checkpoint').length, 1);
  assert.deepEqual([...taskIds], [budget.id]);
  assert.ok((budget.snapshot()?.spent ?? 0) > 0);
  assert.equal(projectTaskCompletion(result, result.toolCalls).badge[1], '已完成');
  assert.deepEqual(restoreLongDevelopment(structuredClone(result.longDevelopment)), result.longDevelopment);
});

test('已验证的阶段反复收到完成回复时，保留证据并标记待继续', async () => {
  const result = await run([write(1), verify, final, final, final], {}, index => { if (index >= 3) elapsed = 207_000; });
  assert.equal(modelRequests, 5);
  assert.equal(result.verification?.status, 'passed');
  assert.equal(result.longDevelopment?.pause, 'no-progress');
  assert.equal(taskOutcome(result).label, '待继续');
  assert.equal(taskInterruption(result), 'long-development');
  const details = taskResultPresentation({ t: 'text', text: result.text, longDevelopment: result.longDevelopment,
    taskInterruption: taskInterruption(result), verification: result.verification });
  assert.match(details.warning, /4 小时.*3 分 27 秒/);
  assert.equal(details.followup, 'task-resume');
});

test('显式轮次、普通任务和工具不可用仍按现有入口处理', async () => {
  const limited = await run([write(1), verify, final], { maxIterations: 2, longDevelopment: { request, extendRounds: false } });
  assert.equal(modelRequests, 3);
  assert.equal(limited.longDevelopment?.stages, 1);
  assert.equal(taskOutcome(limited).incomplete, true);
  const ordinary = await run([write(1), verify, final], { longDevelopment: { request: '> 持续开发4小时', extendRounds: true } });
  assert.equal(modelRequests, 3);
  assert.equal(ordinary.longDevelopment, undefined);
  assert.equal(taskOutcome(ordinary).incomplete, false);
  const unavailable = await run([], { allowedTools: ['read_file'] });
  assert.equal(modelRequests, 0);
  assert.equal(unavailable.longDevelopment?.pause, 'tools-unavailable');
  assert.equal(taskOutcome(unavailable).incomplete, true);
});

test('重复验证和相同文件操作不靠经过时长累计新进展', () => {
  let clock = 0;
  const run = createLongDevelopment(fourHours, workspace, true, () => clock);
  run.observe(write(1), { success: true, changed: true });
  run.observe(verify, { success: true, verification: { status: 'passed' } });
  run.finishToolRound();
  clock = fourHours;
  for (let index = 0; index < 8; index++) {
    run.observe(write(1), { success: true, changed: true });
    run.observe({ ...verify, arguments: { ...verify.arguments, cwd: '.' } }, { success: true, verification: { status: 'passed' } });
    run.finishToolRound();
  }
  assert.equal(run.met(), false);
  assert.equal(run.result().pause, 'no-progress');
});

test('达到时长后失败的独立验证仍让任务未完成', async () => {
  checkFails = true;
  try {
    const result = await run([write(1), verify, '检查失败。'], {}, index => { if (index >= 1) elapsed = index * fourHours; });
    assert.equal(result.verification?.status, 'failed');
    assert.equal(taskOutcome(result).label, '验证失败');
    assert.equal(taskOutcome(result).incomplete, true);
  } finally {
    checkFails = false;
  }
});

test('Git 禁令和审批拒绝在持续运行中有效', async () => {
  const denied: Call = { name: 'exec_command', arguments: { cmd: 'git', args: ['-C', workspace, 'commit', '-m', 'blocked'] } };
  const result = await run([[denied, { name: 'git_commit', arguments: { message: 'blocked' } }, write(1)], verify, final, final, final], {
    allowedTools: ['write_file', 'exec_command', 'discover_project_checks', 'git_commit'],
  });
  assert.equal(nativeCalls.filter(name => name === 'exec_command').length, 1, '仅执行核对命令');
  assert.equal(nativeCalls.includes('git_commit'), false);
  assert.equal(result.verification?.status, 'passed');
  const refused = await run([[write(1), write(2)]], {
    permissionPolicy: parsePermissionPolicy('{"ask":["write_file"]}'),
    onApprovalRequest: async () => 'reject',
  });
  assert.equal(modelRequests, 1);
  assert.equal(refused.rejectedCalls, 1);
  assert.equal(files.size, 0);
  assert.equal(taskOutcome(refused).incomplete, true);
});

test('用户停止后不会在阶段边界继续发请求，已有上下文仍交回桌面宿主', async () => {
  const controller = new AbortController();
  let retained = 0;
  await assert.rejects(run([write(1), write(2)], {
    maxIterations: 2, signal: controller.signal,
    longDevelopment: { request, extendRounds: true, onStage: progress => { if (progress.stages === 2) controller.abort(); } },
    onInterruptedContext: messages => { retained = messages.length; },
  }), { name: 'AbortError' });
  assert.equal(modelRequests, 2);
  assert.equal(files.get('solution.ts'), 'export const version = 2;\n');
  assert.equal(retained, 2);
});

test('阶段切换不重置共享费用限额，续额被拒后不发下一次请求', async () => {
  let decisions = 0;
  const budget = new TaskUsageBudget(0, async () => ++decisions <= 2);
  await assert.rejects(run([write(1), write(2)], { maxIterations: 2, taskUsageBudget: budget }), TaskBudgetPaused);
  assert.equal(decisions, 3);
  assert.equal(modelRequests, 2);
  assert.equal(budget.snapshot()?.limit, 0.00012, '既有零额度规则只认已经批准的上一笔费用');
  assert.equal(budget.snapshot()?.spent, 0.00024);
  assert.equal(files.get('solution.ts'), 'export const version = 2;\n');
});
