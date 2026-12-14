import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import test from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const evidence = resolve(import.meta.dirname, '../../.dgb-local/batch-file-read-20261103');
await mkdir(evidence, { recursive: true });
const root = await mkdtemp(join(evidence, 'files-'));
await mkdir(join(root, 'src/main/plans'), { recursive: true });
await writeFile(join(root, 'a.ts'), 'export const first = 1;\n');
await writeFile(join(root, 'b.ts'), 'export const second = 2;\n');
await writeFile(join(root, 'long.ts'), 'source-'.repeat(10000));
const storage = new Map();
const persisted = new Map();
const reads = [];
const invoke = createPersistentKvFixture(async (command, args = {}) => {
  if (command === 'path_exists') return {success:true,data:false};
  if (command === 'get_api_key') { return 'synthetic-batch-key'; }
  if (command === 'read_file') {
    assert.equal(args.workspacePath, root);
    const target = resolve(root, args.path);
    if (target !== root && !target.startsWith(root + sep)) { return { success: false, error: 'outside workspace' }; }
    reads.push(args.path);
    try { return { success: true, data: await readFile(target, 'utf8') }; }
    catch (error) { return { success: false, error: error.code === 'EISDIR' ? 'READ_FILE_IS_DIRECTORY: 请先list_dir' : error.message }; }
  }
  if (command === 'persist_tool_output') { persisted.set(args.id, args.content); return join(root, args.id + '.json'); }
  return null;
});
Object.assign(globalThis, { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const { executeTool } = await import('../src/api/tools.ts');
const { formatToolResult } = await import('../src/api/toolOutput.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { saveProviderOverride } = await import('../src/api/providerConfig.ts');
const { parsePermissionPolicy } = await import('../src/api/permissionPolicy.ts');

test('真实磁盘夹具经生产工具读取：成功、目录、缺失和越界逐项返回', async () => {
  const result = await executeTool({ name: 'read_files', arguments: { files: [{ path: 'a.ts' }, { path: 'src/main/plans' }, { path: 'missing' }, { path: '../outside' }, { path: 'b.ts' }] } }, { workspacePath: root });
  assert.equal(result.success, false);
  assert.equal(result.result.succeeded, 2);
  assert.equal(result.result.failed, 3);
  assert.match(result.result.files[0].result, /first/);
  assert.match(result.result.files.at(-1).result, /second/);
  assert.match(result.result.files[3].error, /outside/);
});

test('批量结果超过回灌窗口仍完整落盘，模型取得引用和准确失败计数', async () => {
  const call = { name: 'read_files', arguments: { files: [{ path: 'long.ts' }, { path: 'missing' }] } };
  const result = await executeTool(call, { workspacePath: root });
  const output = await formatToolResult(result, call, 8000);
  assert(output.length <= 8000);
  assert.match(output, /read_tool_output/);
  assert.match(output, /"succeeded":1/);
  assert.match(output, /"failed":1/);
  const saved = JSON.parse([...persisted.values()].at(-1));
  assert.equal(saved.files[0].result.next_read.path, 'long.ts');
  assert.equal(saved.files[0].result.rows[0].text.length, 12000);
  assert.equal(saved.files[1].success, false);
});

for (const protocol of ['openai', 'anthropic', 'responses']) {
  test(`${protocol}同轮批量+单文件工具交换完整，模型可恢复部分失败后继续总结`, async () => {
    saveProviderOverride('openai', { protocol });
    let requests = 0;
    const before = reads.length;
    globalThis.fetch = async (_url, init) => {
      requests++;
      const body = JSON.parse(init.body);
      const nativeCalls = [{ id: 'batch-id', name: 'read_files', arguments: { files: [{ path: 'a.ts' }, { path: 'missing' }, { path: 'b.ts' }] } },
        { id: 'single-id', name: 'read_file', arguments: { path: 'a.ts' } }];
      const event = value => 'data: ' + JSON.stringify(value) + '\n\n';
      let stream = '';
      if (requests === 1) {
        const definitions = protocol === 'openai' ? body.tools.map(tool => tool.function.name) : body.tools.map(tool => tool.name);
        assert(definitions.includes('read_files'));
        if (protocol === 'openai') {
          stream = event({ choices: [{ delta: { tool_calls: nativeCalls.map((call, index) => ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } }] });
        } else if (protocol === 'anthropic') {
          stream = nativeCalls.map((call, index) => event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: call.arguments } }) + event({ type: 'content_block_stop', index })).join('') + event({ type: 'message_stop' });
        } else {
          stream = nativeCalls.map(call => event({ type: 'response.output_item.done', item: { type: 'function_call', id: call.id, call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) } })).join('') + event({ type: 'response.completed', response: { status: 'completed' } });
        }
      } else {
        assert.equal(requests, 2);
        const raw = JSON.stringify(body);
        assert(raw.includes('batch-id') && raw.includes('single-id'));
        assert(raw.includes('first') && raw.includes('second') && raw.includes('missing'));
        assert(raw.includes('succeeded') && raw.includes('failed'));
        if (protocol === 'openai') { stream = event({ choices: [{ delta: { content: '已读取两个文件，缺失文件单独说明，继续完成项目总结。' } }] }); }
        else if (protocol === 'anthropic') { stream = event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已读取两个文件，缺失文件单独说明，继续完成项目总结。' } }) + event({ type: 'message_stop' }); }
        else { stream = event({ type: 'response.output_text.delta', delta: '已读取两个文件，缺失文件单独说明，继续完成项目总结。' }) + event({ type: 'response.completed', response: { status: 'completed' } }); }
      }
      return new Response(stream + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await runAgent('阅读项目并总结，不要修改文件', { providerId: 'openai', model: 'gpt-4.1', apiKey: 'synthetic-batch-key', workspacePath: root, maxIterations: 3, maxContextTokens: 16000,allowedTools:['read_file','read_files'] });
    assert.match(result.text, /继续完成项目总结/);
    assert.equal(requests, 2);
    assert.equal(reads.length - before, 4);
  });
}

test('真实Agent循环中批次第二个文件的既有deny规则阻断整批，零宿主读取', async () => {
  saveProviderOverride('openai', { protocol: 'openai' });
  let requests = 0;
  const before = reads.length;
  globalThis.fetch = async () => {
    requests++;
    const delta = requests === 1 ? { tool_calls: [{ index: 0, id: 'denied-batch', type: 'function', function: { name: 'read_files', arguments: JSON.stringify({ files: [{ path: 'a.ts' }, { path: 'b.ts' }] }) } }] } : { content: '权限策略阻断，本批没有读取。' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await runAgent('批量读取', { providerId: 'openai', model: 'gpt-4.1', apiKey: 'synthetic-batch-key', workspacePath: root, maxIterations: 3, maxContextTokens: 16000,allowedTools:['read_file','read_files'],
    permissionPolicy: parsePermissionPolicy(JSON.stringify({ allow: ['read_files'], deny: ['read_file(path:b.ts)'] })) });
  assert.match(result.text, /权限策略阻断/);
  assert.equal(reads.length, before);
});
