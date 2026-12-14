import assert from 'node:assert/strict';
import { writeBinaryFile } from '../src/api/fs.ts';
import { executeTool, describeTool, isMutatingTool, isReadOnlyCall } from '../src/api/tools.ts';
import { checkpointTargets, scopedMutationTarget, requiresWorkspaceVerification, assertAssetCheckpoint } from '../src/api/agentCommandPolicy.ts';
import { AGENT_TOOL_DEFINITIONS } from '../src/api/toolSchemas.ts';
import { toolsForHeadless } from '../src/api/headless.ts';
import { subAgentToolset } from '../src/api/subAgentTools.ts';
import { isGuardedEdit, guardedBinaryWriteReport, guardedFileChange } from '../src/api/taskSafety.ts';
import { toolActivity } from '../src/api/agentActivity.ts';
import { collectTaskArtifacts } from '../src/api/artifacts.ts';

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
const invocations = [];
let response = { success: true, data: { path: 'assets/sprite.png', bytes: 2, sha256: 'f'.repeat(64), fingerprint: `sha256:${'f'.repeat(64)}`, changed: true } };
globalThis.window = { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: async (command, args) => {
  invocations.push({ command, args });
  if (command === 'path_exists') return { success: true, data: true };
  assert.equal(command, 'write_binary_file');
  return response;
} } };
const call = { name: 'write_binary_file', arguments: { path: 'assets/sprite.png', content_base64: 'AP8=' } };
assert.equal(isMutatingTool(call.name), true);
assert.equal(isReadOnlyCall(call), false);
assert.deepEqual(checkpointTargets(call), ['assets/sprite.png']);
assert.equal(scopedMutationTarget(call), 'assets/sprite.png');
assert.equal(requiresWorkspaceVerification(call.name), true);
assert.equal(isGuardedEdit(call, { paths: ['assets/sprite.png'] }), true);
assert.equal(isGuardedEdit(call, { paths: ['unrelated.ts'] }), false);
for (const [encoded, bytes] of [['', 0], ['AA==', 1], ['AP8=', 2], ['AP8A', 3]]) {
  const guarded = guardedBinaryWriteReport({ ...call, arguments: { ...call.arguments, content_base64: encoded } }, {
    workspaceIdentity: 'native', files: [{ path: call.arguments.path, fingerprint: `sha256:${'f'.repeat(64)}` }],
  });
  assert.equal(guarded.bytes, bytes);
  assert.equal(guarded.sha256, 'f'.repeat(64));
}
assert.throws(() => guardedBinaryWriteReport(call, { files: [] }), /原生指纹/);
assert.equal(guardedBinaryWriteReport({ name: 'write_binary_file', arguments: { path: 'x.bin', contentBase64: 'AA==' } }, { files: [{ path: 'x.bin', fingerprint: `sha256:${'f'.repeat(64)}` }] }).bytes, 1);
assert.throws(() => guardedBinaryWriteReport(call, { files: [{ path: call.arguments.path, fingerprint: 'missing' }] }), /原生指纹/);
const snapshotFor = (fingerprint, workspaceIdentity = 'native') => ({ workspaceIdentity, files: [{ path: call.arguments.path, fingerprint }] });
for (const name of ['write_file', 'write_binary_file', 'replace_text', 'delete_file']) {
  const tool = { ...call, name };
  const same = guardedFileChange(tool, snapshotFor(`sha256:${'a'.repeat(64)}`), snapshotFor(`sha256:${'a'.repeat(64)}`));
  assert.equal(same.changed, false);
  assert.equal(guardedFileChange(tool, snapshotFor(`sha256:${'a'.repeat(64)}`), snapshotFor(`sha256:${'b'.repeat(64)}`)).changed, true);
  assert.equal(guardedFileChange(tool, snapshotFor('invalid'), snapshotFor('invalid')).changed, undefined);
  assert.equal(guardedFileChange(tool, snapshotFor('missing'), snapshotFor(`sha256:${'b'.repeat(64)}`, 'other')).changed, undefined);
}
assert.deepEqual(guardedFileChange(call, snapshotFor('missing'), snapshotFor(`sha256:${'b'.repeat(64)}`)), {
  changed: true, fileChange: { path: call.arguments.path, existedBefore: false },
});
assert.ok(toolsForHeadless({ allowWrite: true }).includes(call.name));
assert.ok(!toolsForHeadless({ allowWrite: false }).includes(call.name));
assert.ok(!subAgentToolset(true).includes(call.name), '子任务尚未传递原生二进制回滚授权，不提前开放');
assert.ok(!subAgentToolset(false).includes(call.name));
assert.ok(!subAgentToolset(true, ['read_file']).includes(call.name));
const checkpointState = { workspacePath: 'D:/fixture', failed: false, targets: ['assets/sprite.png'], recorded: new Set(['assets/sprite.png']) };
assertAssetCheckpoint(call.name, checkpointState);
assertAssetCheckpoint('generate_image', checkpointState);
for (const patch of [{ failed: true }, { workspacePath: undefined }, { isSubAgent: true }, { targets: [] }, { recorded: new Set() }]) {
  assert.throws(() => assertAssetCheckpoint(call.name, { ...checkpointState, ...patch }), /原生检查点/);
}
assertAssetCheckpoint('write_file', { ...checkpointState, failed: true });
assert.equal(AGENT_TOOL_DEFINITIONS.filter(tool => tool.name === call.name).length, 1);
assert.equal(new Set(AGENT_TOOL_DEFINITIONS.map(tool => tool.name)).size, AGENT_TOOL_DEFINITIONS.length);
assert.deepEqual(AGENT_TOOL_DEFINITIONS.find(tool => tool.name === call.name).inputSchema.required, ['path', 'content_base64']);
assert.ok(!describeTool(call).includes('AP8='));
assert.equal(toolActivity(call).phase, 'coding');
const artifacts = collectTaskArtifacts({ activity: { entries: [{ kind: 'tool', tool: call.name, file: call.arguments.path, status: 'completed' }] } });
assert.equal(artifacts[0].path, call.arguments.path);
assert.equal(artifacts[0].preview, 'image');
assert.deepEqual(await writeBinaryFile(call.arguments.path, 'AP8=', 'D:/workspace'), response.data);
assert.deepEqual(invocations[0], { command: call.name, args: { path: call.arguments.path, contentBase64: 'AP8=', workspacePath: 'D:/workspace', executionMode: undefined } });
const result = await executeTool(call, { workspacePath: 'D:/workspace' });
assert.equal(result.success, true);
assert.equal(result.result.bytes, 2);
assert.equal(result.changed, true);
assert.ok(!JSON.stringify(result).includes('AP8='));
response = { ...response, data: { ...response.data, changed: false } };
assert.equal((await executeTool(call, { workspacePath: 'D:/workspace' })).changed, false);
const { changed: _changed, ...unconfirmed } = response.data;
response = { success: true, data: unconfirmed };
assert.equal((await executeTool(call, { workspacePath: 'D:/workspace' })).changed, undefined);
response = { success: false, error: '解码失败' };
assert.equal((await executeTool(call, { workspacePath: 'D:/workspace' })).success, false);
await assert.rejects(() => writeBinaryFile('x', '!', 'D:/workspace'), /解码失败/);
response = { success: true };
await assert.rejects(() => writeBinaryFile('x', '', 'D:/workspace'), /二进制写入失败/);
console.log('PASS 二进制工具注册/原生接线/审批分类/检查点/作用域/验证/成果/错误透传；原生执行由Rust专项另验');
