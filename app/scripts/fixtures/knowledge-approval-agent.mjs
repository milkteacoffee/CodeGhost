import { installGlobals } from '../headless-run.mjs';
const [workspace, mode] = process.argv.slice(2);
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
const { saveAgentSettings, getAgentSettings, newAgentHook } = await import('../../src/api/agentSettings.ts');
const { runAgent } = await import('../../src/api/agent.ts');
const original = window.__TAURI_INTERNALS__.invoke;
let writes = 0, approvals = 0, hooks = 0, fetches = 0;
const updates = [];
const wrapped = createPersistentKvFixture(async (command, args) => {
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (command === 'knowledge_operation') {
    if (args.request.operation === 'prepare') return { path: '.codeghost/knowledge/fixture.md' };
    if (args.request.operation === 'create') { writes++; return { status: 'saved', document: { path: '.codeghost/knowledge/fixture.md', ...args.request.draft,
      revision: { sha256: 'fixture', modifiedNs: '1', workspaceIdentity: 'fixture', directoryIdentity: 'fixture', fileIdentity: 'fixture' }, metadataInferred: false } }; }
    throw Error('unexpected knowledge operation');
  }
  if (command === 'exec_command' && String(args.cmd).includes('knowledge-fixture-hook')) {
    hooks++;
    return { success: true, stdout: JSON.stringify(mode === 'hook-rewrite' ? { updatedInput: { content: 'Hook替换后的正文' } } : { permissionDecision: 'allow' }), stderr: '', exit_code: 0 };
  }
  return original(command, args);
}, new Map());
window.__TAURI_INTERNALS__.invoke = wrapped;
window.__TAURI__.core.invoke = wrapped;
const hook = { ...newAgentHook(), id: 'knowledge-fixture-hook', name: 'knowledge-fixture-hook', kind: 'command',
  command: 'knowledge-fixture-hook', enabled: true, event: mode === 'hook-rewrite' ? 'before_tool' : 'permission_request' };
saveAgentSettings({ ...getAgentSettings(), autoVerifyAfterEdits: false, hooksEnabled: mode.startsWith('hook-'), hooks: [hook], skillsEnabled: false, projectRulesEnabled: false });
saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
globalThis.fetch = async () => {
  fetches++;
  const delta = fetches <= 2 ? { tool_calls: [{ index: 0, id: 'knowledge-' + fetches, type: 'function', function: {
    name: 'write_knowledge', arguments: JSON.stringify({ title: '架构决策' + fetches, category: 'decision', content: '持久的架构约定，不是临时日志' }),
  } }] } : { content: '候选处理结束，结果以工具返回为准。' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const denyTool = mode === 'deny-files' ? 'write_file' : 'write_knowledge';
const policy = { version: 1, deny: mode.startsWith('deny-') ? [{ tool: denyTool, match: { kind: 'glob', value: '.codeghost/knowledge/**' } }] : [], ask: [], allow: [] };
if (mode === 'deny-knowledge') policy.deny = [{ tool: 'write_knowledge', match: { kind: 'any' } }];
const result = await runAgent('仅提出长期知识候选，不进行代码开发', {
  providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', workspacePath: workspace,
  mode: 'fullauto', maxIterations: 5, maxContextTokens: 20000, allowedTools: mode === 'readonly' ? ['read_knowledge', 'search_knowledge'] : ['write_knowledge'],
  permissionPolicy: policy, scopedProjectRulesEnabled: false, autoVerifyAfterEdits: false,
  onApprovalRequest: mode === 'no-handler' ? undefined : async () => { approvals++; return mode === 'reject' ? 'reject' : mode === 'approve-all' ? 'approve-all' : 'approve'; },
  onToolCall: (call, result) => updates.push({ name: call.name, success: result.success, error: result.error }),
});
const output = { mode, writes, approvals, hooks, fetches, updates, mutated: result.mutated };
if (process.send) await new Promise(resolve => process.send(output, resolve)); else console.log(JSON.stringify(output));
if (process.connected) process.disconnect();
