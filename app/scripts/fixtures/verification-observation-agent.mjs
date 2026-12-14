import fs from 'node:fs';
import path from 'node:path';
import { installGlobals } from '../headless-run.mjs';

const [workspace, scenario = 'missing', entry = 'agent'] = process.argv.slice(2);
const sessionMode = scenario.startsWith('session-');
const operation = sessionMode ? scenario.slice('session-'.length) : scenario;
const planMode = operation.startsWith('plan-');
const mode = planMode ? operation.slice(5) : operation;
const good = 'export const sum = (left, right) => left + right;\n';
const bad = 'export const sum = (left, right) => left - right;\n';
if (planMode) fs.writeFileSync(path.join(workspace, 'sum.mjs'), good);
if (mode === 'checkpoint-failed') fs.writeFileSync(path.join(workspace, 'sum.mjs'), bad);
fs.writeFileSync(path.join(workspace, 'sum.test.mjs'), 
  "import assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\n" +
  "assert.equal(sum(2, 3), 5);\nassert.equal(sum(-2, 2), 0);\nconsole.log('2 actual assertions passed');\n");
fs.writeFileSync(path.join(workspace, 'changing.test.mjs'),
  "import './sum.test.mjs';\nimport fs from 'node:fs';\nfs.appendFileSync('sum.mjs', '\\n');\n");
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { getAgentSettings, saveAgentSettings } = await import('../../src/api/agentSettings.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { runAgent } = await import('../../src/api/agent.ts');
const { taskOutcome, projectTaskCompletion } = await import('../../src/api/taskOutcome.ts');
const original = window.__TAURI_INTERNALS__.invoke;
const nativeResults = [];
const completionHooks = [];
let commands = 0;
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'create_checkpoint' && mode === 'checkpoint-failed') throw new Error('fixture-checkpoint-unavailable');
  if (command === 'get_api_key') return 'explicit-verification-fixture-key';
  if (command === 'exec_command' && args.cmd === 'fixture-completion-observer') {
    completionHooks.push('task_complete');
    return { success: true, exit_code: 0, stdout: 'explicit hook fixture', stderr: '' };
  }

  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (command === 'discover_project_check_report') return { checks: [{ label: 'Actual assertions', cmd: process.execPath,
    args: ['sum.test.mjs'], source: 'explicit fixture' }], unavailable: [] };
  if (command !== 'exec_command') return original(command, args);
  commands++;
  const result = await original(command, args);
  nativeResults.push(structuredClone(result));
  const changed = structuredClone(result);
  const first = commands === 1;
  if (['missing', 'nonzero-without-observation', 'output-incomplete'].includes(mode)
    || (mode === 'observation-recovers' && first) || (mode === 'ordinary-after-pass' && !first)) {
    delete changed.workspace_changes;
  }
  if (mode === 'invalid') changed.workspace_changes = { paths: ['sum.mjs'], total: 0, complete: true };
  if (mode === 'ordinary-invalid-after-pass' && !first) {
    changed.workspace_changes = { paths: ['ghost.mjs'], total: 1, complete: true, reason: 'Explicit contradictory path fixture' };
  }
  if (mode === 'incomplete') changed.workspace_changes = { paths: [], total: 0, complete: false, reason: 'Explicit scan limit fixture' };
  if (mode === 'contradictory') changed.workspace_changes = { paths: [], total: 0, complete: true, reason: 'Explicit contradictory fixture' };
  if (mode === 'output-incomplete') { changed.success = false; changed.stderr += '\nExplicit incomplete pipe fixture'; }
  if (mode === 'cancelled') { changed.success = false; changed.cancelled = true; changed.exit_code = null; }
  return changed;
}, new Map());
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: sessionMode, skillsEnabled: false, projectRulesEnabled: false,
  hooks: sessionMode ? [{ id: 'completion-observer', name: 'completion-observer', event: 'task_complete', enabled: true,
    command: 'fixture-completion-observer', timeoutSeconds: 1, failurePolicy: 'continue' }] : [] });
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
const call = (name, arguments_) => ({ name, arguments: arguments_ });
const check = call('exec_command', { cmd: process.execPath,
  args: [mode === 'changed' ? 'changing.test.mjs' : 'sum.test.mjs'], verification: true });
const replies = [call('write_file', { path: 'sum.mjs', content: ['repair', 'nonzero-without-observation'].includes(mode) ? bad : good }), check];
if (mode === 'repair') replies.push(call('replace_text', { path: 'sum.mjs', old_text: 'left - right', new_text: 'left + right' }), check);
if (mode === 'observation-recovers') replies.push(call('read_file', { path: 'sum.test.mjs' }), check);
if (['ordinary-after-pass', 'ordinary-invalid-after-pass'].includes(mode)) replies.push(call('exec_command', { cmd: process.execPath,
  args: ['-e', 'console.log("Actual ordinary command")'], verification: false }));
let plan;
if (planMode) {
  const progress = status => call('update_plan_step', { runId: plan.runId, planId: plan.planId,
    attemptId: plan.attemptId, stepId: plan.steps[0].id, status, evidence: '文件已保存，按批准命令独立验收' });
  replies.splice(0, replies.length, '```plan\n' + JSON.stringify({ summary: '验证已有求和模块', steps: [{
    text: '验证已有求和模块', acceptance: '项目断言通过', paths: ['sum.mjs', 'sum.test.mjs'],
    checks: [{ kind: 'command', cmd: check.arguments.cmd, args: check.arguments.args }], dependsOn: [],
  }] }) + '\n```', () => progress('doing'), () => progress('done'));
}
let fetches = 0; let pendingReasonSent = false;
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  pendingReasonSent ||= body.messages.some(message => typeof message.content === 'string' && message.content.includes('工作区变化观察'));
  const next = replies[fetches++];
  const reply = typeof next === 'function' ? next() : next;
  const delta = typeof reply === 'string' ? { content: reply } : reply
    ? { tool_calls: [{ index: 0, id: 'observation-' + fetches, type: 'function',
      function: { name: reply.name, arguments: JSON.stringify(reply.arguments) } }] } : { content: '检查已结束。' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) +
    '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const events = [];
const continuationStates = [];
const prompt = planMode ? '验证已有项目断言，确认验证状态。'
  : '修复并保存求和模块，执行项目断言；不能把缺少观察的成功命令当成验证通过。';
const agentOptions = {
  providerId: 'qwen', model: 'fixture', apiKey: 'explicit-verification-fixture-key', workspacePath: workspace,
  mode: planMode ? 'plan' : 'fullauto', maxIterations: 8, autoVerifyAfterEdits: true, scopedProjectRulesEnabled: false,
  allowedTools: ['write_file', 'replace_text', 'read_file', 'exec_command', 'discover_project_checks', 'update_plan_step'],
  onPlanReady: async draft => { plan = draft.record; return { kind: 'approve' }; },
  onPlanUpdate: current => { plan = current; }, onApprovalRequest: async () => 'approve-all',
};
let result;
const run = async (text, options = {}) => {
  result = await runAgent(text, { ...options, ...agentOptions,
    sessionId: options.sessionId ?? (sessionMode ? 'verification-observation-session' : undefined),
    onToolCall: (tool, output) => {
      events.push({ name: tool.name, output: structuredClone(output) });
      options.onToolCall?.(tool, output);
    },
    onContinuationState: state => {
      continuationStates.push(structuredClone(state));
      options.onContinuationState?.(state);
    },
  });
  return result;
};
let headless;
let persistedSession;
if (entry === 'headless') {
  const { executeHeadless } = await import('../../src/api/headless.ts');
  const { sessionTurnFixture } = await import('../../src/__tests__/sessionTurnFixture.ts');
  headless = await executeHeadless({ prompt, workspace, outputFormat: 'json', allowWrite: true }, {
    checkpoint: false, run, session: { ...sessionTurnFixture(), id: 'verification-headless', workspacePath: workspace,
      messages: [], turnCount: 0 },
    persistSession: session => fs.writeFileSync(workspace + '.session.json', JSON.stringify(session)),
    resolveModel: () => ({ providerId: 'qwen', model: 'fixture', apiKey: 'explicit-verification-fixture-key' }),
  });
  persistedSession = JSON.parse(fs.readFileSync(workspace + '.session.json', 'utf8'));
} else { await run(prompt); }
const summary = { mode: scenario, commands, fetches, plan, text: result.text, planningFailed: result.planningFailed,
  verification: result.verification, delivery: result.delivery, outcome: taskOutcome(result),
  projection: projectTaskCompletion(result, result.toolCalls, result.verification), nativeResults, events, pendingReasonSent,
  source: fs.existsSync(path.join(workspace, 'sum.mjs')) ? fs.readFileSync(path.join(workspace, 'sum.mjs'), 'utf8') : undefined,
  continuationStates, continuationState: result.continuationState, completionHooks,
  headless: headless && { exitCode: headless.exitCode, success: headless.success,
    verification: headless.payload.verification, session: headless.payload.session, persistedSession },
  boundary: 'Actual Node Agent, disk and native safety/command bridge; SSE/credentials and receipt faults are fixtures; plan input files are setup, no safety adapter, not real Provider or Tauri acceptance' };
if (process.send) await new Promise(resolve => process.send(summary, resolve));
else process.stdout.write(JSON.stringify(summary));
if (process.connected) process.disconnect();
