/**
 * 检查点在 agent 循环中的接线验证。
 * 断言：同一检查点逐文件追加首次写前基线；只读运行不建；命令类工具不把目录塞进快照；
 * 建立失败保持文件写入保护，并验证有限恢复。
 */
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

const checkpointCalls: Array<{ runId: string; paths: string[]; label: string }> = [];
const checkpointAttempts: Array<{ runId: string; paths: string[] }> = [];
let checkpointShouldFail = false;
let checkpointFailuresRemaining = 0;
let directoryFailure = false;
let writtenFiles = 0;
const failures: string[] = [];

const invoke = async (command: string, args: Record<string, unknown>) => {
  if (command === 'create_checkpoint') {
    checkpointAttempts.push({ runId: String(args.runId), paths: (args.paths as string[]) || [] });
    if (directoryFailure && (args.paths as string[]).some(path => path.endsWith('purchasing'))) throw new Error('CHECKPOINT_PATH_IS_DIRECTORY: target is a directory');
    if (checkpointFailuresRemaining > 0) { checkpointFailuresRemaining--; throw new Error('sharing violation'); }
    if (checkpointShouldFail) throw new Error('磁盘写入失败');
    checkpointCalls.push({
      runId: String(args.runId),
      paths: (args.paths as string[]) || [],
      label: String(args.label ?? ''),
    });
    return { runId: args.runId, createdAt: '1', label: args.label ?? '', fileCount: (args.paths as string[]).length, totalBytes: 10 };
  }
  if (command === 'write_file') { writtenFiles++; return { success: true, data: 'written' }; }
  if (command === 'remove_empty_dir') return { success: true, data: null };
  if (command === 'replace_text') return { success: true, data: 'replaced' };
  if (command === 'exec_command') return { success: true, stdout: '', stderr: '', exit_code: 0 };
  if (command === 'get_api_key') return 'test-key';
  if (command === 'path_exists') {
    assert.equal(args.path, '.codeghost/permissions.json');
    assert.equal(args.workspacePath, 'D:/tmp-ws');
    return { success: true, data: false };
  }
  if (command === 'read_file') return { success: true, data: 'file body' };
  return { success: true, data: 'D:/tmp-ws' };
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } } };
(globalThis as any).window.__TAURI_INTERNALS__ = { invoke };

let round = 0;
let scriptedCalls: Array<Record<string, unknown>> = [];
(globalThis as any).fetch = async () => {
  round += 1;
  const call = scriptedCalls.shift();
  const payload = call
    ? { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${round}`, function: { name: String(call.name), arguments: JSON.stringify(call.arguments) } }] } }] }
    : { choices: [{ delta: { content: '完成。' } }] };
  return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { runAgent, checkpointTargets } = await import('../api/agent');

const reset = () => {
  checkpointCalls.length = 0;
  checkpointAttempts.length = 0;
  round = 0;
  scriptedCalls = [];
  checkpointShouldFail = false;
  checkpointFailuresRemaining = 0;
  directoryFailure = false; writtenFiles = 0; failures.length = 0;
};

const base = {
  providerId: 'qwen',
  model: 'primary',
  apiKey: 'test-key',
  mode: 'fullauto' as const,
  workspacePath: 'D:/tmp-ws',
  autoVerifyAfterEdits: false,
  onToolCall: (_call: unknown, result: { success: boolean; error?: string }) => { if (!result.success && result.error) failures.push(result.error); },
};

// 1. 纯函数：只有文件写工具才产生路径，命令与目录不产生。
assert.deepEqual(checkpointTargets({ name: 'write_file', arguments: { path: 'src/a.ts', content: 'x' } }), ['src/a.ts']);
assert.deepEqual(checkpointTargets({ name: 'replace_text', arguments: { path: 'src\\b.ts' } }), ['src/b.ts'], '反斜杠归一化');
assert.deepEqual(checkpointTargets({ name: 'delete_file', arguments: { path: 'src/c.ts' } }), ['src/c.ts']);
assert.deepEqual(checkpointTargets({ name: 'exec_command', arguments: { command: 'rm x', cwd: 'src' } }), [], '命令工具不记录 cwd');
assert.deepEqual(checkpointTargets({ name: 'create_dir', arguments: { path: 'src/newdir' } }), [], '建目录不改内容');
assert.deepEqual(checkpointTargets({ name: 'read_file', arguments: { path: 'src/a.ts' } }), [], '只读工具不记录');
assert.deepEqual(checkpointTargets({ name: 'write_file', arguments: { path: 'src/dir/' } }), [], '目录路径不记录');
assert.deepEqual(checkpointTargets({ name: 'write_file', arguments: { path: '.' } }), []);
assert.deepEqual(checkpointTargets({ name: 'write_file', arguments: {} }), []);

// 2. 一次运行内只建一个检查点，且记录的是首次触碰的文件。
reset();
scriptedCalls = [
  { name: 'write_file', arguments: { path: 'src/a.ts', content: '1' } },
  { name: 'write_file', arguments: { path: 'src/b.ts', content: '2' } },
  { name: 'write_file', arguments: { path: 'src/a.ts', content: '3' } },
  { name: 'read_file', arguments: { path: 'src/c.ts' } },
];
await runAgent('改两个文件', base).catch(() => undefined);
assert.equal(checkpointCalls.length, 2, '两个不同文件分别追加基线');
assert.deepEqual(checkpointCalls.map(call => call.paths), [['src/a.ts'], ['src/b.ts']]);
assert.equal(checkpointCalls[0].runId, checkpointCalls[1].runId, '同一运行复用一个检查点');
assert.equal(checkpointCalls[0].label, '文件首次修改前');

// 3. 只读运行不建检查点。
reset();
scriptedCalls = [{ name: 'read_file', arguments: { path: 'src/a.ts' } }];
await runAgent('只看看', { ...base, mode: 'plan' }).catch(() => undefined);
assert.equal(checkpointCalls.length, 0, '只读运行不建立检查点');

// 4. 子 Agent 不建检查点（回滚点由父任务统一持有）。
reset();
scriptedCalls = [{ name: 'write_file', arguments: { path: 'src/a.ts', content: 'x' } }];
await runAgent('子任务写入', { ...base, readOnlySubAgent: false, isSubAgent: true }).catch(() => undefined);
assert.equal(checkpointCalls.length, 0, '子 Agent 不建立自己的回滚点');

// 5. 检查点失败保留原写入保护与错误原因。
reset();
checkpointShouldFail = true;
scriptedCalls = [{ name: 'write_file', arguments: { path: 'src/a.ts', content: 'x' } }];
let failed = false;
try {
  await runAgent('磁盘失败场景', base);
} catch {
  failed = true;
}
assert.equal(failed, false, '检查点失败不能影响主任务');
assert.equal(checkpointCalls.length, 0);
assert.equal(writtenFiles, 0, '真实快照失败不得执行文件写入');
assert(failures.some(error => error.includes('磁盘写入失败')), '原始存储失败原因必须回传');

// 6. 短暂检查点失败后，模型重试时必须重新调用原生存储。
reset();
checkpointFailuresRemaining = 1;
scriptedCalls = [
  { name: 'write_file', arguments: { path: 'src/retry.ts', content: 'first attempt' } },
  { name: 'write_file', arguments: { path: 'src/retry.ts', content: 'retry after checkpoint recovery' } },
];
const recoveredCheckpoint = await runAgent('检查点短暂失败后重试', base);
assert.equal(checkpointAttempts.length, 2, '第二次编辑必须重试原生检查点');
assert.notEqual(checkpointAttempts[0].runId, checkpointAttempts[1].runId, '失败候选使用新的检查点标识');
assert.equal(checkpointCalls.length, 1, '仅成功建立的检查点进入恢复记录');
assert.equal(writtenFiles, 1, '检查点恢复成功后文件编辑继续');
assert.equal(recoveredCheckpoint.editIncomplete, undefined, '成功重试应清除同一路径的编辑失败');

// 7. 检查点持续失败时限制本轮尝试数并保持文件未改动。
reset();
checkpointFailuresRemaining = 5;
scriptedCalls = [
  { name: 'write_file', arguments: { path: 'src/still-blocked.ts', content: 'one' } },
  { name: 'write_file', arguments: { path: 'src/still-blocked.ts', content: 'two' } },
  { name: 'write_file', arguments: { path: 'src/still-blocked.ts', content: 'three' } },
];
const blockedCheckpoint = await runAgent('检查点持续失败', base);
assert.equal(checkpointAttempts.length, 3, '持续存储失败最多尝试三次');
assert.equal(writtenFiles, 0, '没有成功检查点时始终不写入文件');
assert.equal(blockedCheckpoint.editIncomplete, true, '持续检查点故障保持未完成状态');
assert(failures.some(error => error.includes('3/3')), '达到上限时说明检查点尝试次数');

reset(); directoryFailure = true;
scriptedCalls = [
  { name: 'delete_file', arguments: { path: 'purchasing' } },
  { name: 'remove_empty_dir', arguments: { path: 'purchasing' } },
  { name: 'write_file', arguments: { path: 'src/a.ts', content: 'fixed' } },
];
// 模拟用户在本例批准目录操作，才能抵达检查点的目录类型错误分支。
await runAgent('删除空目录并修复源码', { ...base, onApprovalRequest: async () => 'approve' });
assert.equal(writtenFiles, 1, '目录类型错误不应锁死后续文件修改');
assert.equal(checkpointCalls.length, 1);
assert.deepEqual(checkpointCalls[0].paths, ['src/a.ts']);
assert(failures.some(error => error.includes('CHECKPOINT_PATH_IS_DIRECTORY')));

// 8. 不传工作区时不建立检查点（无法定位存储位置）。
reset();
scriptedCalls = [{ name: 'write_file', arguments: { path: 'src/a.ts', content: 'x' } }];
await runAgent('无工作区', { ...base, workspacePath: undefined }).catch(() => undefined);
assert.equal(checkpointCalls.length, 0, '缺少工作区时跳过检查点');

// 9. 检查点目录自身不会被记录。
reset();
scriptedCalls = [{ name: 'write_file', arguments: { path: '.codeghost/checkpoints/x/index.json', content: '{}' } }];
await runAgent('写检查点目录', base).catch(() => undefined);
assert.equal(checkpointCalls.length, 0, '检查点目录被排除，避免自我引用');

console.log('检查点接线测试通过：同ID多文件追加、重复文件不覆盖、只读/子Agent跳过、失败后有限恢复');
