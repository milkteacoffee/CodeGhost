import { createHash } from 'node:crypto';
import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

let execCount = 0;
let realWorkspace: string | undefined;
let denyEdit = false;
const actualExitCodes: Array<number | null> = [];
const observeFiles = (workspace: string) => new Map(readdirSync(workspace, { withFileTypes: true }).map(entry => {
  assert(entry.isFile(), '真实恢复夹具只允许直接文件，不得静默遗漏目录或链接');
  return [entry.name, readFileSync(join(workspace, entry.name)).toString('hex')];
}));
let fixtureRevision = 0;
const fixtureVersion = () => {
  const files = realWorkspace ? [...observeFiles(realWorkspace)].sort() : [['synthetic', String(fixtureRevision)]];
  return { fingerprint: createHash('sha256').update(JSON.stringify(files)).digest('hex'), files: files.length,
    runtimeId: 'a'.repeat(64), environmentFingerprint: 'b'.repeat(64), mutationRevision: 'c'.repeat(64),
    scope: 'non-ignored-workspace', capturedAt: Date.now() };
};
const invoke = async (command: string, args: any = {}) => {
  if (command === 'workspace_code_version') return fixtureVersion();
  if (realWorkspace && command === 'read_file') return readFileSync(join(realWorkspace, args.path), 'utf8');
  if (realWorkspace && command === 'write_file') {
    const target = join(realWorkspace, args.path);
    const existedBefore = existsSync(target);
    const before = existedBefore ? readFileSync(target, 'utf8') : undefined;
    writeFileSync(target, args.content);
    return { success: true, changed: before !== args.content, fileChange: { path: args.path, existedBefore } };
  }
  if (realWorkspace && command === 'replace_text') {
    if (denyEdit) throw new Error('Permission denied EPERM');
    const target = join(realWorkspace, args.path);
    const before = readFileSync(target, 'utf8');
    assert(before.includes(args.oldText));
    const content = before.replace(args.oldText, args.newText);
    writeFileSync(target, content);
    return { success: true, data: 1, changed: before !== content };
  }
  if (realWorkspace && command === 'exec_command') {
    assert.equal(args.cmd, process.execPath);
    assert.deepEqual(args.args, ['verify.cjs']);
    const before = observeFiles(realWorkspace);
    const actual = spawnSync(args.cmd, args.args, { cwd: realWorkspace, encoding: 'utf8', timeout: 10_000, windowsHide: true });
    const after = observeFiles(realWorkspace);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path));
    actualExitCodes.push(actual.status);
    return { success: actual.status === 0 && !actual.error, stdout: actual.stdout || '', stderr: actual.stderr || '', exit_code: actual.status,
      workspace_changes: { paths: changed, total: changed.length, complete: true, ...(!changed.length ? { code_version: fixtureVersion() } : {}) } };
  }
  if (realWorkspace && command === 'discover_project_check_report') {
    return { checks: [{ label: '真实 Node 断言', cmd: process.execPath, args: ['verify.cjs'], source: 'package.json' }], unavailable: [] };
  }
  if (command === 'get_api_key') return 'test-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'create_checkpoint') return { runId: args?.runId, createdAt: new Date().toISOString(),
    label: args?.label, fileCount: args?.paths.length, paths: args?.paths, totalBytes: 0 };
  if (command === 'write_file' || command === 'replace_text') { fixtureRevision++; return { success: true, data: 1, changed: true, fileChange: { path: args.path, existedBefore: fixtureRevision > 1 } }; }
  if (command === 'discover_project_checks') return [{ label: '相关测试', cmd: 'npm', args: ['test'], source: 'package.json' }];
  if (command === 'discover_project_check_report') return { checks: [{ label: '相关测试', cmd: 'npm', args: ['test'], source: 'package.json' }], unavailable: [] };
  if (command === 'exec_command') {
    execCount += 1;
    return execCount === 1
      ? { success: false, stdout: 'FAIL src/auth.test.ts > auth > refreshes token', stderr: '', exit_code: 1,
        workspace_changes: { paths: [], total: 0, complete: true, code_version: fixtureVersion() } }
      : { success: true, stdout: '1 test passed', stderr: '', exit_code: 0,
        workspace_changes: { paths: [], total: 0, complete: true, code_version: fixtureVersion() } };
  }
  throw new Error(`unexpected invoke: ${command}`);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };

const replies = [
  '```tool\n{"name":"write_file","arguments":{"path":"src/auth.ts","content":"export const token = 1"}}\n```',
  '修改完成。',

  '```tool\n{"name":"replace_text","arguments":{"path":"src/auth.ts","old_text":"token = 1","new_text":"token = 2"}}\n```',
  '修复完成。',
  '修改和回归验证均已完成。',
];
let cursor = 0;
const requestBodies: string[] = [];
globalThis.fetch = async (_input, init) => {
  requestBodies.push(String(init?.body || ''));
  const text = replies[Math.min(cursor++, replies.length - 1)];
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { recordVerificationFailure, recordVerificationSuccess, findVerificationHints } = await import('../api/verificationMemory');
recordVerificationFailure('D:\\Projects\\Demo', { command: 'npm test', failedTests: ['auth > refreshes token'], attempts: 1 });
recordVerificationSuccess('D:\\Projects\\Demo', { command: 'npm test', attempts: 2 }, ['src/auth.ts']);
const { buildVerificationRepairPrompt, MAX_VERIFICATION_REPAIR_ROUNDS, runAgent } = await import('../api/agent');
const prompt = buildVerificationRepairPrompt({
  status: 'failed', command: 'npm test', exitCode: 1, attempts: 2,
  failedTests: ['auth > refreshes token'], diagnosticPreview: ['src/auth.ts:4 token mismatch'],
});
assert(prompt.includes('不能直接宣称任务完成') && prompt.includes('auth > refreshes token') && prompt.includes('src/auth.ts:4'));
assert.equal(MAX_VERIFICATION_REPAIR_ROUNDS, 3);

const { createCommandFailureGuard, createEditFailureGuard } = await import('../api/progressGuard');
const commandGuard = createCommandFailureGuard();
const ordinaryCommand = { name: 'exec_command', arguments: { cmd: 'node', args: ['verify.cjs'], cwd: 'D:/Projects/Demo' } };
commandGuard.observe(ordinaryCommand, { success: false, result: { success: false, exit_code: 1, stdout: 'secret should not persist' } });
assert(commandGuard.incomplete() && commandGuard.recoverable());
assert(!commandGuard.describe().includes('secret') && !commandGuard.describe().includes('verify.cjs'));
commandGuard.observe(ordinaryCommand, { success: true, result: { success: true, exit_code: 0 } });
assert(!commandGuard.incomplete(), '同一普通命令成功重跑后才清除失败');
commandGuard.observe(ordinaryCommand, { success: false, error: '用户拒绝执行：exec_command' });
assert(commandGuard.incomplete() && !commandGuard.recoverable(), '用户拒绝不得触发自动恢复');
const batchGuard = createEditFailureGuard();
batchGuard.observe({ name: 'batch_replace', arguments: { edits: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] } }, {
  success: false, error: '部分批次需要恢复', result: { status: 'recovery_required', changed: ['src/a.ts'], reverted: [], conflicts: ['src/b.ts'] },
});
assert(batchGuard.incomplete() && batchGuard.recoverable(), '批量替换部分失败必须保留所有未完成目标');
batchGuard.observe({ name: 'batch_replace', arguments: { edits: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] } }, {
  success: true, result: { status: 'committed', changed: ['src/a.ts', 'src/b.ts'], reverted: [], conflicts: [] },
});
assert(!batchGuard.incomplete(), '批次最终提交后应清除全部未完成目标');
const guard = createEditFailureGuard();
const failedCall = { name: 'replace_text', arguments: { path: 'src/a.ts' } };
guard.observe(failedCall, { success: false, error: 'target text missing' });
guard.observe({ name: 'read_file', arguments: { path: 'src/a.ts' } }, { success: true });
guard.observe({ name: 'write_file', arguments: { path: 'src/b.ts' } }, { success: true });
assert(guard.incomplete() && guard.recoverable(), '读取或修改其他文件不能清除失败');
guard.observe({ name: 'delete_file', arguments: { path: 'src/a.ts' } }, { success: true });
assert(guard.incomplete(), '删除文件不等于完成编辑');
guard.observe({ name: 'write_file', arguments: { path: 'src/a.ts' } }, { success: true });
assert(!guard.incomplete(), '同目标成功重写可以恢复失败替换');
guard.observe(failedCall, { success: false, error: 'Permission denied EPERM' });
assert(guard.incomplete() && !guard.recoverable(), '权限拒绝不能触发自主恢复重试');
assert(!guard.describe().includes('EPERM'), '不持久化原始错误或源码');

const result = await runAgent('修复令牌刷新并验证', {
  providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 8, autoVerifyAfterEdits: true, workspacePath: 'D:\\Projects\\Demo',
});

assert.equal(execCount, 2, '失败后必须修改并再次执行验证');
assert(requestBodies.some(body => body.includes('<verification_failed>') && body.includes('refreshes token')), '失败证据必须回灌给模型');
assert(requestBodies.some(body => body.includes('历史验证线索') && body.includes('src/auth.ts')), '相似的已解决线索必须跨会话回灌');
assert.equal(result.verification?.status, 'passed');
assert.equal(result.verification?.attempts, 2);
assert.equal(result.verification?.repairRounds, 1);
assert(result.text.includes('回归验证均已完成'), JSON.stringify([cursor,result.text]));
assert(findVerificationHints('D:\\Projects\\Demo', { command: 'npm test' }).length >= 1);
console.log('verification repair smoke: passed');

// HTTP responses are fixtures; writes, child execution, failure and repaired output are real.
realWorkspace = mkdtempSync(join(tmpdir(), 'codeghost-real-repair-'));
try {
  writeFileSync(join(realWorkspace, 'package.json'), JSON.stringify({ scripts: { test: 'node verify.cjs' } }));
  writeFileSync(join(realWorkspace, 'verify.cjs'), "const assert = require('node:assert/strict'); const { sum } = require('./sum.cjs'); assert.equal(sum(2, 3), 5); console.log('sum assertions passed');\n");
  const tool = (name: string, arguments_: object) => '```tool\n' + JSON.stringify({ name, arguments: arguments_ }) + '\n```';
  const command = { cmd: process.execPath, args: ['verify.cjs'], verification: true };
  replies.splice(0, replies.length,
    tool('write_file', { path: 'sum.cjs', content: 'exports.sum = (a, b) => a - b;\n' }),
    '已实现。',
    tool('replace_text', { path: 'sum.cjs', old_text: 'a - b', new_text: 'a + b' }),
    '修复完成。',
    '已修复并实际通过断言。');
  cursor = 0;
  requestBodies.length = 0;
  const actualResult = await runAgent('实现求和函数并验证', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 1,
    autoVerifyAfterEdits: true, workspacePath: realWorkspace,
  });
  assert.deepEqual(actualExitCodes, [1, 0], '必须由真实子进程先失败再通过');
  assert(readFileSync(join(realWorkspace, 'sum.cjs'), 'utf8').includes('a + b'));
  assert(requestBodies.some(body => body.includes('AssertionError')), '真实断言错误必须进入下一轮模型请求');
  assert.equal(actualResult.verification?.status, 'passed');
  assert.equal(actualResult.verification?.attempts, 2);
  assert.equal(actualResult.verification?.repairRounds, 1);
  assert.equal(actualResult.budgetExhausted, false, '真实文件开发须在主轮次边界后完成修复和复验');
  console.log('真实文件与 Node 子进程：Agent 写入→断言失败→修复→同一检查通过');

  const { taskOutcome, projectTaskCompletion } = await import('../api/taskOutcome');
  // 无任何成功写入时，失败编辑也必须进入未完成状态；无关成功不能清除失败。
  writeFileSync(join(realWorkspace, 'sum.cjs'), 'exports.sum = (a, b) => a - b;\n');
  replies.splice(0, replies.length,
    tool('replace_text', { path: 'sum.cjs', old_text: 'not present', new_text: 'a + b' }),
    '已经修复完成。');
  cursor = 0;
  const failedEdit = await runAgent('修复求和', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 5,
    autoVerifyAfterEdits: true, workspacePath: realWorkspace,
  });
  assert.equal(taskOutcome(failedEdit).incomplete, true, '失败编辑后仅口头完成不得成为成功任务');
  assert.equal(projectTaskCompletion(failedEdit, failedEdit.toolCalls).status, 'err');
  assert.equal(cursor, 4, '持续口头结束最多追加两次恢复提示，不得无限消耗');
  assert.equal(failedEdit.mutated, false, '失败编辑不能伪造已修改文件');
  assert(readFileSync(join(realWorkspace, 'sum.cjs'), 'utf8').includes('a - b'));

  replies.splice(0, replies.length,
    tool('replace_text', { path: 'sum.cjs', old_text: 'not present', new_text: 'a + b' }),
    '已经修复完成。',
    tool('read_file', { path: 'sum.cjs' }),
    tool('replace_text', { path: 'sum.cjs', old_text: 'a - b', new_text: 'a + b' }),
    tool('exec_command', command),
    '修复后真实断言通过。');
  cursor = 0; requestBodies.length = 0; actualExitCodes.length = 0;
  const recoveredEdit = await runAgent('修复求和', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 7,
    autoVerifyAfterEdits: true, workspacePath: realWorkspace,
  });
  assert(requestBodies.some(body => body.includes('<edit_recovery_required>')), '提前结束时必须发送编辑恢复提示');
  assert.deepEqual(actualExitCodes, [0], '恢复必须真实执行固定验证命令');
  assert.equal(taskOutcome(recoveredEdit).incomplete, false);
  assert.deepEqual(recoveredEdit.delivery.changedPaths, ['sum.cjs'], '真实恢复修改必须留下交付路径证据');
  assert.equal(recoveredEdit.verification?.status, 'passed');
  assert(readFileSync(join(realWorkspace, 'sum.cjs'), 'utf8').includes('a + b'));
  console.log('真实文件：替换失败→拒绝口头完成→修正替换→真实断言通过');

  // 普通 exec_command 也不能在非零退出后靠口头总结结束；它必须用同一命令成功重跑清除失败。
  writeFileSync(join(realWorkspace, 'sum.cjs'), 'exports.sum = (a, b) => a - b;\n');
  replies.splice(0, replies.length,
    tool('exec_command', { cmd: process.execPath, args: ['verify.cjs'] }),
    '命令失败，但任务完成。',
    tool('replace_text', { path: 'sum.cjs', old_text: 'a - b', new_text: 'a + b' }),
    '已修复。',
    tool('exec_command', { cmd: process.execPath, args: ['verify.cjs'] }),
    '普通命令已修复并成功重跑。');
  cursor = 0; requestBodies.length = 0; actualExitCodes.length = 0;
  const ordinaryCalls: string[] = [];
  const ordinaryCommandResult = await runAgent('实现求和并执行脚本', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 8,
    autoVerifyAfterEdits: false,
    onToolCall: call => ordinaryCalls.push(call.name),
  });
  assert.deepEqual(actualExitCodes, [1, 0], `普通命令必须真实先失败再用同一命令通过；calls=${ordinaryCalls.join(',')}`);
  assert(requestBodies.some(body => body.includes('<command_failure_recovery_required>')), '普通命令失败必须回灌恢复提示');
  assert.equal(ordinaryCommandResult.commandIncomplete, undefined, '同一普通命令通过后不得留下失败状态');
  assert.equal(taskOutcome({ ...ordinaryCommandResult, verification: undefined, delivery: { ...ordinaryCommandResult.delivery, required: false } }).incomplete,
    false, '命令失败已清除；单独检查时排除文件交付与验证门禁');
  assert(readFileSync(join(realWorkspace, 'sum.cjs'), 'utf8').includes('a + b'));
  writeFileSync(join(realWorkspace, 'sum.cjs'), 'exports.sum = (a, b) => a - b;\n');
  replies.splice(0, replies.length, tool('exec_command', { cmd: process.execPath, args: ['verify.cjs'] }), '命令失败但已完成。');
  cursor = 0; requestBodies.length = 0; actualExitCodes.length = 0;
  const failedOrdinaryCommand = await runAgent('运行普通脚本', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 5,
    autoVerifyAfterEdits: false,
  });
  assert.deepEqual(actualExitCodes, [1], '普通命令失败负控制必须真实执行');
  assert.equal(failedOrdinaryCommand.commandIncomplete, true);
  // 普通探测失败只形成指令警告；真正的项目检查与失败编辑仍由独立门禁阻止完成。
  const warning = projectTaskCompletion({ ...failedOrdinaryCommand, verification: undefined }, failedOrdinaryCommand.toolCalls);
  assert.equal(warning.badge[0], 'warning', '普通命令非零退出必须保留可见警告');
  assert.match(warning.badge[1], /指令警告/);
  assert.doesNotMatch(warning.badge[1], /验证通过|已完成/);
  console.log('真实普通命令：非零退出→修复→相同命令通过；失败负控制保留原退出码与指令警告');

  denyEdit = true;
  replies.splice(0, replies.length,
    tool('replace_text', { path: 'sum.cjs', old_text: 'a + b', new_text: 'a - b' }),
    '已完成。');
  cursor = 0; requestBodies.length = 0;
  const deniedEdit = await runAgent('修复求和', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 5,
    autoVerifyAfterEdits: true, workspacePath: realWorkspace,
  });
  denyEdit = false;
  assert.equal(taskOutcome(deniedEdit).incomplete, true);
  assert.equal(cursor, 2, '权限失败不得触发恢复轮次');
  assert(!requestBodies.some(body => body.includes('<edit_recovery_required>')));

  replies.splice(0, replies.length, tool('replace_text', { path: 'sum.cjs', old_text: 'absent', new_text: 'a - b' }), '完成');
  cursor = 0;
  const controller = new AbortController();
  await assert.rejects(runAgent('修改求和', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 5,
    workspacePath: realWorkspace, signal: controller.signal,
    onToolCall: () => controller.abort(),
  }));
  assert.equal(cursor, 1, '用户取消后不得发起编辑恢复请求');
  console.log('拒绝及取消负控制：均不继续恢复、不误报完成');
} finally {
  rmSync(realWorkspace, { recursive: true, force: true });
  realWorkspace = undefined;
}
