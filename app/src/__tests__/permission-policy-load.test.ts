import assert from 'node:assert/strict';

let response: unknown = { success: true, data: false };
let configuration = '{"version":1,"deny":["write_file"]}';
let failure: Error | undefined;
const invoke = async (command: string, args: Record<string, unknown>) => {
  assert.equal(args.path, '.codeghost/permissions.json');
  assert.equal(args.workspacePath, 'D:/fixture');
  if (command === 'path_exists') {
    if (failure) throw failure;
    return response;
  }
  assert.equal(command, 'read_file');
  return { success: true, data: configuration };
};
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke } } });
const { loadPermissionPolicy } = await import('../api/permissionPolicy');
assert.deepEqual(await loadPermissionPolicy('D:/fixture'), { version: 1, deny: [], allow: [], ask: [] });
response = { success: true, data: true };
assert.equal((await loadPermissionPolicy('D:/fixture')).deny[0].tool, 'write_file');
configuration = '{invalid';
await assert.rejects(loadPermissionPolicy('D:/fixture'), /JSON/);
response = { success: false, error: '工作区边界拒绝' };
await assert.rejects(loadPermissionPolicy('D:/fixture'), /工作区边界拒绝/);
failure = new Error('原生桥不支持 path_exists');
await assert.rejects(loadPermissionPolicy('D:/fixture'), /原生桥不支持/);
console.log('权限策略加载：缺失、真实规则、解析失败、边界拒绝与桥接缺失均符合合同');
