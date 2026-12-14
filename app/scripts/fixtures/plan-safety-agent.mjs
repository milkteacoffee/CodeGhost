import fs from 'node:fs';
import path from 'node:path';
import { installGlobals } from '../headless-run.mjs';

const [workspace, mode] = process.argv.slice(2);
const good = 'export const sum = (left, right) => left + right;\n';
const bad = 'export const sum = (left, right) => left - right;\n';
const external = 'External edit must not be overwritten\n';
fs.writeFileSync(path.join(workspace, 'sum.test.mjs'),
  "import assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\n" +
  "assert.equal(sum(2, 3), 5);\nassert.equal(sum(-2, 2), 0);\nconsole.log('2 actual assertions passed');\n");
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { getAgentSettings, saveAgentSettings } = await import('../../src/api/agentSettings.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { runAgent } = await import('../../src/api/agent.ts');
const { taskOutcome, projectTaskCompletion } = await import('../../src/api/taskOutcome.ts');
const original = window.__TAURI_INTERNALS__.invoke;
const native = [];
let injected = false;
const withStorage = createPersistentKvFixture(async (command, args) => {
  if (command === 'get_api_key') return 'explicit-plan-fixture-key';
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (mode === 'conflict' && command === 'verify_task_snapshot' && !injected) {
    injected = true;
    fs.writeFileSync(path.join(workspace, 'sum.mjs'), external);
  }
  if (command === 'discover_project_check_report') return { checks: [{ label: 'Actual assertions', cmd: process.execPath,
    args: ['sum.test.mjs'], source: 'explicit fixture' }], unavailable: [] };
  try {
    const result = await original(command, args);
    if (['capture_task_snapshot', 'verify_task_snapshot', 'guarded_task_edit', 'exec_command'].includes(command)) {
      native.push({ command, result: structuredClone(result) });
    }
    return result;
  } catch (error) {
    native.push({ command, error: String(error) });
    throw error;
  }
}, new Map());
// Keep command preparation, consumption and release in the same real bridge.
const invoke = (command, args) => {
  if (command === 'prepare_command') native.push({ command, mode: args.request.executionMode });
  return ['prepare_command', 'discard_command', 'prepare_file_action', 'discard_file_action'].includes(command)
    ? original(command, args) : withStorage(command, args);
};
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
let plan;
const call = (name, arguments_) => ({ name, arguments: arguments_ });
const progress = status => call('update_plan_step', { runId: plan.runId, planId: plan.planId,
  attemptId: plan.attemptId, stepId: plan.steps[0].id, status, evidence: '已保存模块，使用批准命令独立验收' });
const draft = { summary: '保存并验证求和模块', steps: [{ text: '保存求和模块', acceptance: '项目断言通过',
  paths: ['sum.mjs', 'sum.test.mjs'], checks: [{ kind: 'command', cmd: process.execPath, args: ['sum.test.mjs'] }],
  dependsOn: [] }] };
const planFence = String.fromCharCode(96).repeat(3);
const replies = [planFence + 'plan\n' + JSON.stringify(draft) + '\n' + planFence, () => progress('doing'),
  call('write_file', { path: 'sum.mjs', content: mode === 'repair' ? bad : good })];
if (mode === 'repair') replies.push(call('exec_command', { cmd: process.execPath, args: ['sum.test.mjs'], verification: true }),
  call('replace_text', { path: 'sum.mjs', old_text: 'left - right', new_text: 'left + right' }));
replies.push(() => progress('done'));
let fetches = 0;
let failureReturned = false;
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  failureReturned ||= JSON.stringify(body.messages).includes('AssertionError');
  const next = replies[fetches++];
  const reply = typeof next === 'function' ? next() : next;
  const delta = typeof reply === 'string' ? { content: reply } : reply
    ? { tool_calls: [{ index: 0, id: 'plan-' + fetches, type: 'function',
      function: { name: reply.name, arguments: JSON.stringify(reply.arguments) } }] }
    : { content: '文件保存与检查已结束。' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) +
    '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const events = [];
let result; let failure;
try { result = await runAgent('编写并保存求和模块，执行项目测试并独立验收，出错后修复再验证。', {
  providerId: 'qwen', model: 'fixture', apiKey: 'explicit-plan-fixture-key', workspacePath: workspace,
  mode: 'plan', maxIterations: 10, autoVerifyAfterEdits: true, scopedProjectRulesEnabled: false,
  allowedTools: ['write_file', 'replace_text', 'read_file', 'exec_command', 'discover_project_checks', 'update_plan_step'],
  onPlanReady: async draft_ => { plan = draft_.record; return { kind: mode === 'decline-plan' ? 'reject' : 'approve' }; },
  onPlanUpdate: current => { plan = current; }, onApprovalRequest: async request =>
    request.tool.name === 'exec_command' && ['reject', 'timeout'].includes(mode) ? mode : 'approve-all',
  onToolCall: (tool, output) => events.push({ name: tool.name, output: structuredClone(output) }),
}); } catch (error) { failure = String(error); }
const summary = { mode, fetches, plan, events, native, failureReturned, failure, text: result?.text,
  rejectedCalls: result?.rejectedCalls,
  outcome: result ? taskOutcome(result) : undefined,
  projection: result ? projectTaskCompletion(result, result.toolCalls, result.verification) : undefined,
  verification: result?.verification, delivery: result?.delivery,
  source: fs.existsSync(path.join(workspace, 'sum.mjs')) ? fs.readFileSync(path.join(workspace, 'sum.mjs'), 'utf8') : undefined,
  boundary: 'Actual Agent, native safety/command bridge, disk and Node assertions; SSE/credentials are explicit fixtures, not real Provider or Tauri acceptance' };
if (process.send) await new Promise(resolve => process.send(summary, resolve));
else process.stdout.write(JSON.stringify(summary));
if (process.connected) process.disconnect();
