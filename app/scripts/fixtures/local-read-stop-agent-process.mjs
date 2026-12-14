import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { installGlobals } from '../headless-run.mjs';

const [workspace, protocol] = process.argv.slice(2);
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { saveAgentSettings, getAgentSettings } = await import('../../src/api/agentSettings.ts');
const { localReadController } = await import('../../src/api/localReadControl.ts');
const { runAgent } = await import('../../src/api/agent.ts');
const original = window.__TAURI_INTERNALS__.invoke;
let reached, release, requests = 0, reads = 0;
const entered = new Promise(resolve => { reached = resolve; });
const blocked = new Promise(resolve => { release = resolve; });
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'capture_task_snapshot') return { workspaceIdentity: workspace,
    files: args.paths.map(filename => ({ path: filename, fingerprint: 'sha256:' + createHash('sha256')
      .update(fs.readFileSync(path.join(workspace, filename))).digest('hex') })) };
  if (command === 'read_file') { reads++; reached(); await blocked; }
  if (['read_project_instructions', 'read_scoped_project_instructions'].includes(command)) return [];
  return original(command, args);
}, new Map());
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
saveAgentSettings({ ...getAgentSettings(), fileReadCacheEnabled: true, readOnlyOutputReuseEnabled: true,
  hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
saveProviderOverride('openai', { enabled: true, protocol, models: ['gpt-4.1'], flagshipModel: 'gpt-4.1' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['openai'], modelOrder: {} });
const event = value => 'data: ' + JSON.stringify(value) + '\n\n';
globalThis.fetch = async () => {
  requests++;
  const args = { files: [{ path: 'sample.txt' }] };
  let stream;
  if (protocol === 'openai') {
    stream = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'controlled-read', type: 'function',
      function: { name: 'read_files', arguments: JSON.stringify(args) } }] } }] });
  } else if (protocol === 'anthropic') {
    stream = event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use',
      id: 'controlled-read', name: 'read_files', input: args } })
      + event({ type: 'content_block_stop', index: 0 }) + event({ type: 'message_stop' });
  } else {
    stream = event({ type: 'response.output_item.done', item: { type: 'function_call', id: 'controlled-read',
      call_id: 'controlled-read', name: 'read_files', arguments: JSON.stringify(args) } })
      + event({ type: 'response.completed', response: { status: 'completed' } });
  }
  return new Response(stream + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const parent = new AbortController(), updates = [];
const running = runAgent('读取这个独立文件，等待我点击停止', { sessionId: 'local-read-stop-' + protocol,
  providerId: 'openai', model: 'gpt-4.1', apiKey: 'synthetic-local-read-key', workspacePath: workspace,
  mode: 'fullauto', signal: parent.signal, maxIterations: 3, maxContextTokens: 32000,
  allowedTools: ['read_files'], autoVerifyAfterEdits: false, scopedProjectRulesEnabled: false,
  onToolCall: (_call, result) => updates.push(result.success) }).then(
    result => ({ result }), error => ({ error }));
let enterTimer, stopTimer;
try {
  await Promise.race([entered, new Promise((_, reject) => {
    enterTimer = setTimeout(() => reject(Error('fixture did not reach read')), 10000);
  })]);
  clearTimeout(enterTimer);
  const started = performance.now();
  parent.abort();
  const stopped = await Promise.race([running, new Promise((_, reject) => {
    stopTimer = setTimeout(() => reject(Error('agent still waiting for native read')), 500);
  })]);
  clearTimeout(stopTimer);
  assert.equal(stopped.error?.name, 'AbortError');
  assert.equal(requests, 1);
  assert.equal(reads, 1);
  assert(!updates.includes(true));
  assert.equal(localReadController.getSnapshot().pending, 1);
  console.log(JSON.stringify({ protocol, stopWaitMs: performance.now() - started,
    stoppedBeforeNativeReturn: true, providerRequests: requests, successfulToolResults: 0,
    provider: 'synthetic-SSE-only', paidProvider: 'not_run', desktop: 'not_run' }));
} finally {
  clearTimeout(enterTimer); clearTimeout(stopTimer); parent.abort(); release();
  await running;
  const expires = performance.now() + 1500;
  while (localReadController.getSnapshot().pending && performance.now() < expires) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual(localReadController.getSnapshot(), { pending: 0, queued: 0 });
}
