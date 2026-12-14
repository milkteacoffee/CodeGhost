import assert from 'node:assert/strict';
import { assertNativeToolCalls, NON_NATIVE_TOOL_CALL_MESSAGE } from '../api/toolCallContract';

for (const text of ['```tool\n{"name":"write_file","arguments":{}}\n```', '<tool_call>{}</tool_call>', '{"tool_calls":[]}', '```function_call\n{}\n```']) {
  assert.throws(() => assertNativeToolCalls(text, 0, 1), error => error instanceof Error && error.message.includes(NON_NATIVE_TOOL_CALL_MESSAGE));
  assert.doesNotThrow(() => assertNativeToolCalls(text, 1, 1));
  assert.doesNotThrow(() => assertNativeToolCalls(text, 0, 0));
}
for (const text of ['你好', '这里解释 tool_calls 字段。', '```json\n{"name":"sample"}\n```', '```ts\nconst arguments = {};\n```']) {
  assert.doesNotThrow(() => assertNativeToolCalls(text, 0, 1));
}
console.log('标准工具调用契约：文本伪调用报错，普通正文及代码示例不误报');

// 真实 chat/Agent 路径，只替换网络与原生桥；拒绝正文调用不得触发文件写入。
const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
let writes = 0;
const invoke = async (command: string) => {
  if (command === 'get_api_key') return 'test-key';
  if (command === 'write_file') { writes++; return {}; }
  throw new Error(`unsupported fixture command: ${command}`);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };
let requests = 0;
let reply = '```tool\n{"name":"write_file","arguments":{"path":"unsafe.txt","content":"no"}}\n```';
globalThis.fetch = async () => {
  requests++;
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { runAgent } = await import('../api/agent');
await assert.rejects(() => runAgent('写一个文件', { providerId: 'deepseek', model: 'test-model', mode: 'fullauto', maxIterations: 2 }), /NON_NATIVE_TOOL_CALL/);
assert.equal(writes, 0);
assert.equal(requests, 4, '按新需求最多三次格式修正，坏响应始终零执行');
for (const text of ['<name="path" string="true">unsafe.txt',
  '<function=write_file><parameter=path>unsafe.txt</parameter><parameter=content>no</parameter></function>',
  '<｜DSML｜invoke name="write_file"><｜DSML｜parameter name="path" string="true">unsafe.txt</｜DSML｜parameter></｜DSML｜invoke>']) {
  reply = text;
  const before = requests;
  await assert.rejects(() => runAgent('写一个文件', { providerId: 'deepseek', model: 'test-model', mode: 'fullauto', maxIterations: 2 }), /NON_NATIVE_TOOL_CALL/);
  assert.equal(writes, 0, text);
  assert.equal(requests, before + 4, '格式不兼容最多三次修正，仍受原任务预算约束');
}
console.log('真实 Agent 接线：伪工具调用报错、零写入、三次修正上限');
