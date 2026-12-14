import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { createActivityStore } from '../api/agentActivity';
import { workspaceAdmission } from '../api/workspaceAdmission';

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
const pending = new Map<string, (result: object) => void>();
const cancelled: string[] = [];
let nextStarted: ((id: string) => void) | undefined;
let failCancellation = false;
const calls: string[] = [];
const invoke = async (command: string, args: any = {}) => {
  calls.push(command);
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'checkpoint_capture') return null;
  if (command === 'path_exists') {
    assert.equal(args.path, '.codeghost/permissions.json');
    assert.equal(args.workspacePath, 'D:/fixture');
    return { success: true, data: false };
  }
  if (command === 'exec_command') {
    assert.equal(typeof args.commandId, 'string');
    return new Promise(resolve => { pending.set(args.commandId, resolve); nextStarted?.(args.commandId); });
  }
  if (command === 'cancel_command') {
    cancelled.push(args.commandId);
    if (failCancellation) throw Error('Native cancellation unavailable');
    return;
  }
  throw Error(`Unexpected native call: ${command}`);
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { execCommand } = await import('../api/terminal');
const { runAgent } = await import('../api/agent');
const { runHooks } = await import('../api/hooks');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
const stopped = { success: false, cancelled: true, stdout: 'partial output', stderr: 'stopped', exit_code: 1,
  workspace_changes: { paths: ['src/index.ts'], total: 1, complete: true } };
const finish = (id: string, result = stopped) => { pending.get(id)!(result); pending.delete(id); };
const started = () => new Promise<string>(resolve => { nextStarted = resolve; });

const early = new AbortController();
early.abort();
await assert.rejects(execCommand('node', [], undefined, undefined, undefined, undefined, false, early.signal), { name: 'AbortError' });
assert.equal(calls.length, 0, 'Already stopped work cannot start a native command');

const controller = new AbortController();
const commandStarted = started();
let settled = false;
const command = execCommand('node', ['long.js'], undefined, 600, undefined, 'D:/fixture', true, controller.signal)
  .finally(() => { settled = true; });
const id = await commandStarted;
controller.abort();
await Promise.resolve();
assert.deepEqual(cancelled, [id]);
assert.equal(settled, false, 'Stopping waits for actual native cleanup and evidence');
finish(id);
assert.deepEqual((await command).workspace_changes, stopped.workspace_changes);
assert.equal((await command).stdout, 'partial output');

const completeController = new AbortController();
const completeStarted = started();
const completed = execCommand('node', ['short.js'], undefined, undefined, undefined, undefined, false, completeController.signal);
finish(await completeStarted, { ...stopped, success: true, cancelled: false, exit_code: 0 });
assert.equal((await completed).success, true);
const beforeLateCancel = cancelled.length;
completeController.abort();
assert.equal(cancelled.length, beforeLateCancel, 'Finished commands remove abort listeners');

failCancellation = true;
const failedController = new AbortController();
const failedStarted = started();
const failedDelivery = execCommand('node', ['long.js'], undefined, undefined, undefined, undefined, false, failedController.signal);
const failedId = await failedStarted;
failedController.abort();
finish(failedId, { ...stopped, cancelled: false });
assert.match((await failedDelivery).stderr, /停止请求未送达/);
failCancellation = false;

const tool = (name: string, args: object) => '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';
let requests = 0;
globalThis.fetch = async () => {
  requests++;
  const content = tool('exec_command', { cmd: 'node', args: ['--test'] }) + '\n'
    + tool('write_file', { path: 'must-not-run.ts', content: 'unexpected' });
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(content) }] })}\n\ndata: [DONE]\n\n`);
};
const agentController = new AbortController();
const activityStore = createActivityStore();
const activity = activityStore.begin('work:test', 'D:/fixture');
const results: any[] = [];
const agentStarted = started();
const agent = runAgent('Run project checks', { providerId: 'deepseek', model: 'fixture', mode: 'fullauto',
  workspacePath: 'D:/fixture', maxIterations: 3, signal: agentController.signal,
  onToolStart: call => activity.toolStarted(call, true),
  onToolCall: (call, result) => { results.push(result); activity.toolFinished(call, result); },
});
const rejected = assert.rejects(agent, { name: 'AbortError' });
const agentId = await agentStarted;
agentController.abort();
activity.publish({ phase: 'stopping', detail: 'stopping' });
assert.equal(results.length, 0);
assert.throws(() => workspaceAdmission.acquire('D:/fixture', false), /冲突任务/, 'Workspace remains occupied during native cleanup');
finish(agentId);
await rejected;
assert.equal(results.length, 1, 'Cancellation evidence is delivered exactly once before abort propagates');
assert.deepEqual(results[0].result.workspace_changes, stopped.workspace_changes);
assert.equal(requests, 1, 'No further model turn starts after stopping');
assert(!calls.includes('write_file'), 'The remainder of a tool batch does not execute after stopping');
assert.equal(activityStore.get('work:test')?.phase, 'stopping');
activity.finish('stopped', 'stopped');
const entry = activityStore.get('work:test')!.entries.find(row => row.kind === 'tool')!;
assert.equal(entry.status, 'interrupted');
assert.equal(entry.commandEvidence?.stdout, 'partial output');
assert.equal(activityStore.get('work:test')?.failedTools, 0, 'User interruption is not a failed check');
assert.equal(workspaceAdmission.activeCount(), 0);
workspaceAdmission.acquire('D:/fixture', false).release();

const hookController = new AbortController();
const hookSettings = { ...getAgentSettings(), hooksEnabled: true, hooks: [
  { id: 'first', name: 'first', event: 'task_start' as const, command: 'long hook', enabled: true, timeoutSeconds: 600, failurePolicy: 'continue' as const },
  { id: 'second', name: 'second', event: 'task_start' as const, command: 'must not run', enabled: true, timeoutSeconds: 600, failurePolicy: 'continue' as const },
] };
let hookCalls = 0;
const hooks = await runHooks(hookSettings, 'task_start', { signal: hookController.signal }, async (_cmd, _timeout, _env, signal) => {
  hookCalls++;
  assert.equal(signal, hookController.signal);
  hookController.abort();
  return { ...stopped, diagnostics: [], test_failures: [] };
});
assert.equal(hookCalls, 1);
assert.equal(hooks[0].cancelled, true);
assert.equal(hooks[0].stdout, 'partial output');
assert.deepEqual(await runHooks(hookSettings, 'task_start', { signal: hookController.signal }), []);

saveAgentSettings(hookSettings);
const startHookController = new AbortController();
const hookStarted = started();
const hookEvents: any[] = [];
const hookedAgent = runAgent('Run project checks', { providerId: 'deepseek', model: 'fixture', mode: 'fullauto',
  workspacePath: 'D:/fixture', signal: startHookController.signal, onHook: result => hookEvents.push(result) });
const hookRejected = assert.rejects(hookedAgent, { name: 'AbortError' });
const hookId = await hookStarted;
startHookController.abort();
finish(hookId);
await hookRejected;
assert.equal(hookEvents.length, 1);
assert.equal(hookEvents[0].cancelled, true);
assert.equal(requests, 1, 'Stopping task_start prevents model requests and remaining hooks');
assert.equal(workspaceAdmission.activeCount(), 0);

saveAgentSettings({ ...hookSettings, hooks: [{ ...hookSettings.hooks[0], event: 'task_error' }] });
const errorHookController = new AbortController();
const errorHookStarted = started();
const errorHookEvents: any[] = [];
const errorAgent = runAgent('Run project checks', { providerId: 'deepseek', model: 'fixture', mode: 'fullauto',
  workspacePath: 'D:/fixture', signal: errorHookController.signal, onHook: result => errorHookEvents.push(result),
  onModelRequest: () => { throw Error('fixture model failure'); } });
const errorRejected = assert.rejects(errorAgent, { name: 'AbortError' });
const errorHookId = await errorHookStarted;
errorHookController.abort();
finish(errorHookId);
await errorRejected;
assert.equal(errorHookEvents.length, 1);
assert.equal(errorHookEvents[0].cancelled, true, 'Stopping during task_error is reported as interruption');
assert.equal(workspaceAdmission.activeCount(), 0);
console.log('Command cancellation passed: signal propagation, native cleanup barrier, evidence, batch stop, activity and hooks');
