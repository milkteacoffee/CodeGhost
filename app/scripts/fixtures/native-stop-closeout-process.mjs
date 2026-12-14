// Each subprocess has isolated KV/module state; all host/Git/SSE/observer faults are explicit fixtures.
import { createPersistentKvFixture } from '../../src/__tests__/persistent-kv-fixture.ts';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const [workspace, mode = 'both'] = process.argv.slice(2);
const controller = new AbortController();
const fact = { kind: 'git_stop_unconfirmed', operation: '状态', cleanup_timeout_ms: 2000,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '明确注入返回false' };
const disk = new Map([
  ['codeghost.prefs.v1', JSON.stringify({ providerId: 'qwen', model: 'fixture' })],
  ['codeghost.agent-settings.v1', JSON.stringify({ projectRulesEnabled: mode === 'outer', hooksEnabled: false, skillsEnabled: false })],
]);
const storage = new Map();
let failFlush = false;
let gitCalls = 0;
let fetchCalls = 0;
let errorCalls = 0;
let resultCalls = 0;
const events = [];
const invokes = [];
const fallback = async (command, args) => {
  invokes.push(command);
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'list_configured_providers') return [{ id: 'qwen', has_key: true }];
  if (command === 'read_project_instructions' && mode === 'outer' && first) {
    const { markStopUnconfirmed } = await import('../../src/api/executionFailure.ts');
    controller.abort();
    throw markStopUnconfirmed(new Error('外层原始停止错误'), fact,
      { sourceTaskId: 'retained', tasks: [{ id: 'retained', title: '保留任务', status: 'failed', stopFailure: fact,
        isolationRecovery: { id: 'retained-native', path: workspace + '/candidate', workspacePath: workspace, cleanup: 'deferred' } }] },
      [{ stage: 'tool_observer', message: '原始工具观察失败' }]);
  }
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (command === 'git_list_files') return { success: true, data: ['source.txt'] };
  if (command === 'create_checkpoint') return { runId: 'fixture-checkpoint', createdAt: new Date().toISOString(), fileCount: 1, totalBytes: 1 };
  if (command === 'git_status') {
    gitCalls++;
    if (mode === 'ordinary') { controller.abort(); throw new Error('普通取消'); }
    if (mode !== 'uncancelled') controller.abort();
    return { success: false, error: '原生共享入口停止未确认', stop_failure: fact };
  }
  if (command === 'read_file') throw new Error('后续工具不得执行');
  return null;
};
const kv = createPersistentKvFixture(fallback, disk);
const invoke = (command, args) => {
  if (command === 'persistent_kv_set' && args.key === 'codeghost.native-closeout-fixture' && failFlush) return Promise.reject(new Error('明确注入原生flush写入失败'));
  return kv(command, args);
};
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,String(v)), removeItem: k => storage.delete(k), clear: () => storage.clear(), key: i => [...storage.keys()][i] ?? null, get length() { return storage.size; } };
globalThis.window = { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } }, __CODEGHOST_TEST__: true, __CODEGHOST_HEADLESS__: true,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {}, localStorage };
globalThis.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__;
const { runNativeHeadless, initializeNativeCore, flushNativeCore } = await import('../../src/api/nativeHeadless.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { persistentStorage } = await import('../../src/api/persistentKv.ts');
await initializeNativeCore();
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
await flushNativeCore();
let first = mode !== 'success';
globalThis.fetch = async (_url, init) => {
  fetchCalls++;
  const body = JSON.parse(init.body);
  const isChild = body.messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'));
  const calls = first ? mode === 'dispatch' && !isChild
    ? [{ name: 'dispatch_subagents', arguments: { tasks: [{ id: 'reader', title: '子任务停止来源', instruction: '读取Git' }] } }, { name: 'read_file', arguments: { path: 'source.txt' } }]
    : [{ name: 'git_status', arguments: { repo_path: '.' } }, { name: 'read_file', arguments: { path: 'source.txt' } }]
    : [];
  const delta = calls.length ? { tool_calls: calls.map((call,index) => ({ index, id: 'c-' + fetchCalls + '-' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : { content: '后续正常任务' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const options = { signal: controller.signal, onEvent: event => {
  events.push(structuredClone(event));
  if (event.type === 'error' && event.stopFailure) {
    errorCalls++;
    if (['flush', 'both', 'mutate', 'dispatch'].includes(mode)) {
      failFlush = true;
      persistentStorage.setItem('codeghost.native-closeout-fixture', 'pending');
    }
    if (['both','mutate','dispatch'].includes(mode)) throw new Error('明确注入error通知失败');
  }
  if (event.type === 'result') {
    resultCalls++;
    if (mode === 'mutate') {
      event.payload.stopFailure.operation = 'tampered'; event.payload.stopContext = { tasks: [] };
      event.payload.stopPrimaryError = 'tampered'; event.payload.stopFollowupFailures.length = 0;
      event.payload.exitCode = 0; event.exitCode = 0; event.payload.success = true;
    }
    if (['terminal','both','mutate','dispatch','outer','ordinary'].includes(mode)) throw new Error('明确注入result通知失败');
  }
} };
if (mode === 'no-event') delete options.onEvent;
let result;
let rejected;
try { result = await runNativeHeadless(JSON.stringify({ prompt: '停止任务', workspace, allowWrite: true, outputFormat: 'stream-json', maxRounds: 4 }), options); }
catch (error) { rejected = error.message; }
const firstFetchCalls = fetchCalls;
first = false;
failFlush = false;
persistentStorage.setItem('codeghost.native-closeout-fixture', 'recovered');
await flushNativeCore();
// 停止未确认的旧项目必须保持隔离；另一个独立项目仍应正常运行。
const freshWorkspace = mkdtempSync(join(tmpdir(), 'codeghost-native-fresh-'));
const fresh = await runNativeHeadless(JSON.stringify({ prompt: '新的任务', workspace: freshWorkspace, allowWrite: false, outputFormat: 'json', maxRounds: 1 }));
const message = { result, rejected, gitCalls, fetchCalls: firstFetchCalls, errorCalls, resultCalls, invokes, events,
  fresh: { success: fresh.success, exitCode: fresh.exitCode, stopFailure: fresh.payload.stopFailure, stopFollowupFailures: fresh.payload.stopFollowupFailures },
  diskSessionCount: JSON.parse(disk.get('codeghost.sessions') || '{"work":[]}').work.length };
if (process.send) await new Promise(resolve => process.send(message, resolve));
else process.stdout.write(JSON.stringify(message));
if (process.connected) process.disconnect();
