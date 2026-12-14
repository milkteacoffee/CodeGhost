import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import test from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const evidence = resolve(import.meta.dirname, '../../.dgb-local/project-read-storage-20261104');
await mkdir(evidence, { recursive: true });
const root = await mkdtemp(join(evidence, 'project-'));
for (let index = 0; index < 80; index += 1) await writeFile(join(root, 'module-' + index + '.ts'), 'export const projectPart' + index + ' = ' + index + ';\n');
const disk = new Map();
const local = new Map();
const reads = [];
let failSessions = false;
const native = createPersistentKvFixture(async (command, args = {}) => {
  if (command === 'path_exists') return {success:true,data:false};
  if (command === 'get_api_key') return 'synthetic-only-key';
  if (command === 'read_file') {
    const target = resolve(root, args.path);
    assert.ok(target.startsWith(root + sep));
    assert.equal(args.workspacePath, root);
    reads.push(args.path);
    return { success: true, data: await readFile(target, 'utf8') };
  }
  return null;
}, disk);
const invoke = async (command, args = {}) => {
  if (failSessions && command === 'persistent_kv_set' && args.key === 'codeghost.sessions') throw new Error('synthetic session storage unavailable');
  return native(command, args);
};
Object.assign(globalThis, { localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const kv = await import('../src/api/persistentKv.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig.ts');

test('80份真实合成文件分40批读取，第33轮会话保存故障不变成预算拒绝', async () => {
  saveProviderOverride('openai', { enabled: true, protocol: 'openai', baseUrl: 'https://synthetic.invalid/v1' });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['openai'], modelOrder: {} });
  await kv.flushPersistentKv();
  let requests = 0;
  let returnedResults = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests += 1;
    if (requests > 1) {
      const result = body.messages.filter(message => message.role === 'tool').at(-1);
      assert.ok(result, '下一轮必须包含生产工具结果');
      assert.match(result.content, /projectPart/);
      assert.match(result.content, /"succeeded":2/);
      returnedResults += 1;
    }
    if (requests === 33) {
      failSessions = true;
      kv.persistentStorage.setItem('codeghost.sessions', '{"work":[]}');
    }
    const files = [2 * (requests - 1), 2 * (requests - 1) + 1].map(index => ({ path: 'module-' + index + '.ts' }));
    const delta = requests <= 40 ? { tool_calls: [{ index: 0, id: 'read-batch-' + requests, type: 'function',
      function: { name: 'read_files', arguments: JSON.stringify({ files }) } }] } : { content: '已按40批读取80份合成源文件，仅本合成项目范围；会话保存异常仍需处理。' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1000, completion_tokens: 40 } })
      + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const toolResults = [];
  const result = await runAgent('阅读整个合成项目，分批读取后总结，不执行写操作', { providerId: 'openai', model: 'synthetic-model',
    apiKey: 'synthetic-only-key', workspacePath: root, maxIterations: 45, maxContextTokens: 128000,
    onToolCall: (call, outcome) => toolResults.push({ name: call.name, success: outcome.success }) });
  assert.match(result.text, /40批读取80份合成源文件/);
  assert.equal(requests, 41);
  assert.equal(returnedResults, 40);
  assert.equal(new Set(reads).size, 80);
  assert.equal(reads.length, 80);
  assert.equal(toolResults.filter(item => item.name === 'read_files' && item.success).length, 40);
  assert.ok(kv.persistenceIssues().some(issue => issue.key === 'codeghost.sessions'));
  await assert.rejects(() => kv.flushPersistentKv(), /PERSISTENT_KV_UNSAVED/);
  failSessions = false;
  await kv.retryPersistentKv();
  assert.equal(disk.get('codeghost.sessions'), '{"work":[]}');
  await writeFile(join(evidence, 'agent-project-read.json'), JSON.stringify({ status: 'passed', files: reads.length,
    batches: toolResults.length, requests, returnedResults, injectedFailureAtRequest: 33,
    scope: 'production-agent-real-synthetic-files-mocked-native-kv-and-model-not-real-provider' }, null, 2));
});
