import assert from 'node:assert/strict';
let response: unknown = { success: true, data: '' };
const calls: unknown[] = [];
(globalThis as any).window = { __TAURI_INTERNALS__: { invoke: async (_command: string, args: unknown) => {
  calls.push(args);
  return response;
} } };
const { readFile } = await import('../api/fs');
assert.equal(await readFile('empty.ts', 'D:/test-project'), '', '空文件是合法读取结果');
assert.deepEqual(calls[0], { path: 'empty.ts', workspacePath: 'D:/test-project' });
response = { success: true, data: '正常源码' };
assert.equal(await readFile('source.ts'), '正常源码');
for (const data of [undefined, null, false, 0, {}]) {
  response = { success: true, data };
  await assert.rejects(readFile('invalid.ts'), /Failed to read file/, '异常返回不能被当成文本');
}
response = { success: false, data: '', error: '文件不在授权工作区内' };
await assert.rejects(readFile('outside.ts'), /文件不在授权工作区内/);
console.log('空文件读取、工作区参数与失败返回测试通过');
