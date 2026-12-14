import fs from 'node:fs';
import path from 'node:path';
import { installGlobals } from '../headless-run.mjs';
const [workspace, mode = 'steady'] = process.argv.slice(2);
for (let index = 0; index < 30; index++) fs.writeFileSync(path.join(workspace, `actual-${index}.txt`), 'real disk file');
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { getAgentSettings, saveAgentSettings } = await import('../../src/api/agentSettings.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { runAgent } = await import('../../src/api/agent.ts');
const { sessionFileCache } = await import('../../src/api/sessionFileCache.ts');
const original = window.__TAURI_INTERNALS__.invoke;
let queries = 0; let probes = 0; let requests = 0; let step = 0;
const bodies = []; const events = [];
const wrapped = createPersistentKvFixture(async (command, args) => {
  if (command === 'capture_directory_snapshot') probes++;
  if (command === 'list_dir') queries++;
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  return original(command, args);
}, new Map());
window.__TAURI_INTERNALS__.invoke = wrapped;
window.__TAURI__.core.invoke = wrapped;
saveAgentSettings({ ...getAgentSettings(), fileReadCacheEnabled: false, directoryReadCacheEnabled: !['off', 'current'].includes(mode),
  readOnlyOutputReuseEnabled: mode === 'current', hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
globalThis.fetch = async (_url, init) => {
  requests++; step++;
  const body = JSON.parse(init.body);
  if (step === 4) bodies.push(body.messages.filter(item => item.role === 'tool').map(item => String(item.content)));
  const delta = step <= 3 ? { tool_calls: [{ index: 0, id: `directory-${requests}`, type: 'function',
    function: { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } }] } : { content: '目录只读观察完成' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
    + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const turns = [];
const count = ['steady', 'off', 'current'].includes(mode) ? 12 : 3;
for (let index = 0; index < count; index++) {
  if (index === 1 && mode === 'change') fs.writeFileSync(path.join(workspace, 'externally-created.txt'), 'external change');
  if (index === 1 && mode === 'off-next') saveAgentSettings({ ...getAgentSettings(), directoryReadCacheEnabled: false });
  if (index === 1 && mode === 'discard') sessionFileCache.discard('directory-session');
  const sessionId = mode === 'isolation' && index === 1 ? 'other-session' : 'directory-session';
  const before = { queries, probes, requests }; step = 0;
  const result = await runAgent('查看目录三次后总结，只做只读观察', { sessionId, providerId: 'qwen', model: 'fixture',
    apiKey: 'explicit-fixture-key', workspacePath: workspace, mode: 'fullauto', maxIterations: 6,
    maxContextTokens: 200000, allowedTools: ['list_dir'], autoVerifyAfterEdits: false, scopedProjectRulesEnabled: false,
    onToolCall: (call, toolResult) => events.push({ name: call.name, success: toolResult.success, cache: toolResult.cache }) });
  turns.push({ queries: queries - before.queries, probes: probes - before.probes, requests: requests - before.requests,
    stats: result.toolCacheStats, bodies: bodies.at(-1), idle: sessionFileCache.getSnapshot(), text: result.text });
}
const output = { mode, queries, probes, requests, turns, events,
  outputChars: bodies.flat().reduce((sum, body) => sum + body.length, 0),
  boundary: 'actual Agent/Node/native read-only directory probe; explicit synthetic model SSE/KV/usage, not real Provider or Tauri UI' };
if (process.send) await new Promise(resolve => process.send(output, resolve));
else process.stdout.write(JSON.stringify(output));
if (process.connected) process.disconnect();
