import { installGlobals } from '../headless-run.mjs';
const [workspace, scenario] = process.argv.slice(2);
const protocol = scenario === 'deny-after-warm' ? 'openai' : scenario;
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { saveAgentSettings, getAgentSettings } = await import('../../src/api/agentSettings.ts');
const { parsePermissionPolicy } = await import('../../src/api/permissionPolicy.ts');
const { runAgent } = await import('../../src/api/agent.ts');
let reads = 0, probes = 0;
const original = window.__TAURI_INTERNALS__.invoke;
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'read_file') reads++;
  if (command === 'capture_task_snapshot') probes++;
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
async function run(denied = false) {
  const requests = [], updates = [];
  const before = { reads, probes };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    const id = 'batch-' + requests.length;
    const args = { files: [{ path: 'a.txt' }, { path: 'b.txt' }] };
    const complete = requests.length > 2;
    let stream;
    if (protocol === 'openai') {
      stream = event({ choices: [{ delta: complete ? { content: '完成合成批量读取检查' } : { tool_calls: [
        { index: 0, id, type: 'function', function: { name: 'read_files', arguments: JSON.stringify(args) } },
      ] } }] });
    } else if (protocol === 'anthropic') {
      stream = complete ? event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
        + event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成合成批量读取检查' } })
        : event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id,
          name: 'read_files', input: args } }) + event({ type: 'content_block_stop', index: 0 });
      stream += event({ type: 'message_stop' });
    } else {
      stream = complete ? event({ type: 'response.output_text.delta', delta: '完成合成批量读取检查' })
        : event({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: id,
          name: 'read_files', arguments: JSON.stringify(args) } });
      stream += event({ type: 'response.completed', response: { status: 'completed' } });
    }
    return new Response(stream + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  await runAgent('读取同批两个文件两次后总结', { sessionId: 'batch-reuse-session', providerId: 'openai', model: 'gpt-4.1',
    apiKey: 'synthetic-batch-cache-key', workspacePath: workspace, mode: 'fullauto', maxIterations: 4,
    maxContextTokens: 32000, allowedTools: ['read_files'], autoVerifyAfterEdits: false, scopedProjectRulesEnabled: false,
    ...(denied ? { permissionPolicy: parsePermissionPolicy(JSON.stringify({ allow: ['read_files'],
      deny: ['read_file(path:b.txt)'] })) } : {}),
    onToolCall: (_call, result) => updates.push({ success: result.success, hit: result.cache?.hit }) });
  const final = JSON.stringify(requests.at(-1));
  return { reads: reads - before.reads, probes: probes - before.probes, requests: requests.length,
    hits: updates.map(update => update.hit), successes: updates.map(update => update.success),
    hasFull: final.includes('FIRST safe file content'), hasReference: final.includes('cache_reference') };
}
const first = await run();
const denied = scenario === 'deny-after-warm' ? await run(true) : undefined;
console.log(JSON.stringify({ first, denied, paidProvider: 'not_run' }));
