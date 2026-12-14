import { runPreparedFile } from './fixtures/prepared-file.mjs';
import { runPreparedCommand } from './fixtures/prepared-command.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { installGlobals } from './headless-run.mjs';
import { installNodeRuntime } from './node-command-bridge.mjs';
import { startRefactor } from './native-refactor-bridge.mjs';

assert.ok(process.env.CODEGHOST_NATIVE_EXE, '必须显式选择生产源码构建的原生EXE');
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || '../.dgb-local/超越计划-第三批-20260920/任务F/native-bridge');
const workspace = join(evidence, `synthetic-${Date.now()}`);
await mkdir(workspace, { recursive: true });
const git = args => execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args], { cwd: workspace, windowsHide: true, encoding: 'utf8' });
git(['init', '-q']); git(['config', 'user.name', 'CodeGhost验收']); git(['config', 'user.email', 'test@localhost.invalid']);
git(['config', 'core.autocrlf', 'false']);
for (let position = 0; position < 15; position++) await writeFile(join(workspace, `module${position}.ts`), 'export const config = 1;\r\nconsole.log(config); // config\r\n');
await writeFile(join(workspace, 'verify.cjs'), "const fs = require('node:fs'); if (!fs.existsSync('module0.ts')) process.exit(1);\n");
await writeFile(join(workspace, 'package.json'), JSON.stringify({ scripts: { test: 'node verify.cjs' } }));
git(['add', '.']); git(['commit', '-qm', '合成基线']);
await writeFile(join(workspace, 'unrelated.txt'), '用户未提交内容');
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const runtime = installNodeRuntime(workspace, true);
window.__TAURI_INTERNALS__.invoke = runtime.invoke;
window.__TAURI__ = { core: { invoke: runtime.invoke } };
const { refactorOperation } = await import('../src/api/refactor.ts');
const { dispatchSubAgents } = await import('../src/api/subAgentDispatch.ts');
const context = { workspacePath: workspace };
const report = { status: 'partial', workspace, executable: process.env.CODEGHOST_NATIVE_EXE, tests: [] };
try {
  await assert.rejects(() => runtime.invoke('read_file', { path: 'module0.ts', workspacePath: join(workspace, 'fake') }), /未登记/);
  const denied = installNodeRuntime(workspace, false);
  await assert.rejects(() => denied.invoke('refactor_operation', { operationId: 'readonly', request: { operation: 'list_recoveries' } }), /allow-write/);
  report.tests.push('未登记工作区及无写授权拒绝');
  const parentLease = await runtime.invoke('workspace_lock_acquire', { path: workspace, readOnly: false });
  const childLease = await runtime.invoke('workspace_lock_acquire', { path: workspace, readOnly: true, parentLeaseId: parentLease });
  assert.notEqual(parentLease, childLease);
  const competing = installNodeRuntime(workspace, true);
  await assert.rejects(() => competing.invoke('workspace_lock_acquire', { path: workspace, readOnly: true }), /冲突/);
  await runtime.invoke('workspace_lock_release', { leaseId: parentLease });
  await assert.rejects(() => competing.invoke('workspace_lock_acquire', { path: workspace, readOnly: false }), /冲突/);
  await runtime.invoke('workspace_lock_release', { leaseId: childLease });
  const nextLease = await competing.invoke('workspace_lock_acquire', { path: workspace, readOnly: false });
  await competing.invoke('workspace_lock_release', { leaseId: nextLease });
  report.tests.push('跨原生helper共享桌面锁登记、独立租约及只读子任务保留父保护');
  const secondPath = join(evidence, 'next-' + Date.now());
  await mkdir(secondPath);
  const secondRuntime = installNodeRuntime(secondPath, true);
  const sessionKey = 'e'.repeat(64);
  const take = (host, path) => host.invoke('workspace_lock_acquire', { path, readOnly: false, sessionKey });
  const first = await take(runtime, workspace);
  try {
    await assert.rejects(take(secondRuntime, secondPath), /会话/);
    await assert.rejects(secondRuntime.invoke('workspace_lock_acquire', { path: secondPath, readOnly: false, sessionKey: 'raw-session-id' }), /会话/);
  } finally { await runtime.invoke('workspace_lock_release', { leaseId: first }); }
  const handedOff = await take(secondRuntime, secondPath);
  try {
    assert.notEqual(handedOff, first);
    await assert.rejects(take(runtime, workspace), /会话/);
  } finally { await secondRuntime.invoke('workspace_lock_release', { leaseId: handedOff }); }
  report.tests.push('同一会话不同根目录互斥、畸形会话摘要拒绝、接手后旧目录不能重入');
  const preview = await refactorOperation({ operation: 'rename_preview', request: { old_name: 'config', new_name: 'settings' } }, context);
  assert.equal(preview.files.length, 15);
  const renamed = await refactorOperation({ operation: 'apply_rename', preview_id: preview.id, allow_syntactic: true,
    request: { old_name: 'config', new_name: 'settings' } }, context);
  assert.equal(renamed.status, 'committed'); assert.equal(renamed.changed.length, 15);
  const restored = await refactorOperation({ operation: 'rollback_batch', id: renamed.id, confirmed: true }, context);
  assert.equal(restored.reverted.length, 15);
  assert.equal(await readFile(join(workspace, 'unrelated.txt'), 'utf8'), '用户未提交内容');
  report.tests.push('十五文件原生预览/执行/原字节回退');
  const blocked = await dispatchSubAgents([{ id: 'dirty', title: '保留用户文件', instruction: '拒绝写入', paths: ['module0.ts'] }],
    { providerId: 'offline', model: 'offline', workspacePath: workspace, mode: 'fullauto' },
    async () => assert.fail('父工作区有修改时不得运行子任务'));
  assert.match(blocked.tasks[0].error, /干净的父工作区/);
  assert.equal(await readFile(join(workspace, 'unrelated.txt'), 'utf8'), '用户未提交内容');
  assert.match(git(['status', '--porcelain']), /\?\? unrelated\.txt/);
  report.tests.push('父工作区未提交时拒绝自动合并，保留用户文件');
  git(['add', '--', 'unrelated.txt']);
  git(['commit', '-qm', '固定隔离任务合成输入']);
  assert.equal(git(['status', '--porcelain']), '');
  const baseResult = { text: '实际原生写入', thinking: '', providerId: 'offline', model: 'offline', usage: { inputTokens: 0, outputTokens: 0 },
    usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 5, successfulToolCalls: 5, rejectedCalls: 0, mutated: true, verification: { status: 'passed' } };
  const { DEFAULT_SUB_AGENT_WRITE_PARALLEL } = await import('../src/api/subAgentRecovery.ts');
  const roots = new Set(); let active = 0; let maximum = 0;
  let releaseStarted;
  const allStarted = new Promise(resolveStarted => { releaseStarted = resolveStarted; });
  const concurrency = Math.min(3, DEFAULT_SUB_AGENT_WRITE_PARALLEL);
  assert.ok(concurrency >= 2);
  const writeTasks = Array.from({ length: concurrency }, (_, index) => ({ id: `write-${index}`, title: '真实隔离写',
    instruction: `${index}`, paths: [`module${index}.ts`, `new${index}.ts`] }));
  const reviewed = new Set();
  const dispatched = await dispatchSubAgents(writeTasks, { providerId: 'offline', model: 'offline', workspacePath: workspace, mode: 'fullauto',
    onApprovalRequest: async ({ tool }) => tool.name === 'exec_command' ? 'approve' : 'reject' },
    async (instruction, options) => {
      if (!/^\d+$/.test(instruction)) {
        const index = writeTasks.findIndex((_, i) => instruction.includes(`module${i}.ts`));
        assert.ok(index >= 0);
        assert.ok(!options.allowedTools?.includes('write_file'));
        assert.equal(await readFile(join(options.workspacePath, `module${index}.ts`), 'utf8'), `export const changed${index} = 2;\n`);
        assert.equal(await readFile(join(options.workspacePath, `new${index}.ts`), 'utf8'), 'export const fresh = 3;\n');
        reviewed.add(index);
        return { ...structuredClone(baseResult), text: '未发现问题', mutated: false };
      }
      roots.add(options.workspacePath); active++; maximum = Math.max(active, maximum);
      if (active === concurrency) releaseStarted();
      try {
        assert.notEqual(options.workspacePath, workspace);
        let startTimeout;
        try {
          await Promise.race([allStarted, new Promise((resolveTimeout, rejectTimeout) => {
            startTimeout = setTimeout(() => rejectTimeout(new Error('并行工作树未在15秒内同时开始执行')), 15000);
          })]);
        } finally { clearTimeout(startTimeout); }
        const { workspaceAdmission, flushNativeWorkspaceLock } = await import('../src/api/workspaceAdmission.ts');
        const lease = workspaceAdmission.acquire(options.workspacePath, false);
        try { await lease.bindNative(); }
        finally { lease.release(); await flushNativeWorkspaceLock(); }
        assert.equal((await runtime.invoke('read_file', { workspacePath: options.workspacePath.replace(/\\/g, '/'), path: 'unrelated.txt' })).success, true);
        assert.equal((await runtime.invoke('read_file', { workspacePath: options.workspacePath, path: 'unrelated.txt' })).data, '用户未提交内容');
        const index = Number(instruction);
        const updated = await runPreparedFile(runtime.invoke, 'write_file', { workspacePath: options.workspacePath, path: `module${index}.ts`, content: `export const changed${index} = 2;\n` });
        assert.equal(updated.success, true);
        await runPreparedFile(runtime.invoke, 'write_file', { workspacePath: options.workspacePath, path: `new${index}.ts`, content: 'export const fresh = 3;\n' });
        const checked = await runPreparedCommand(runtime.invoke, { workspacePath: options.workspacePath, cmd: process.execPath, args: ['verify.cjs'], timeoutSecs: 30 });
        assert.equal(checked.success, true); assert.equal(checked.exit_code, 0);
        return structuredClone(baseResult);
      } finally { active--; }
    });
  assert.equal(dispatched.toolResult.success, true, JSON.stringify(dispatched.tasks));
  assert.equal(reviewed.size, concurrency);
  assert.equal(roots.size, concurrency); assert.equal(maximum, concurrency, '真实Worktree执行重叠');
  for (let index = 0; index < concurrency; index++) assert.match(await readFile(join(workspace, `module${index}.ts`), 'utf8'), /changed/);
  for (const path of roots) await assert.rejects(() => runtime.invoke('read_file', { workspacePath: path, path: 'module0.ts' }), /未登记/);
  report.tests.push(`${concurrency} 份真实 Git Worktree 并行、实际命令验证、合并和撤销子工作区授权`);
  assert.equal(git(['status', '--porcelain']), '');
  let attempted = false;
  const failed = await dispatchSubAgents([{ id: 'failed', title: '失败隔离', instruction: '失败', paths: ['module3.ts'] }],
    { providerId: 'offline', model: 'offline', workspacePath: workspace, mode: 'fullauto' }, async (_instruction, options) => {
      const result = await runPreparedFile(runtime.invoke, 'write_file', { workspacePath: options.workspacePath, path: 'module3.ts', content: '失败改动' });
      attempted = result.success;
      return { ...baseResult, toolCalls: 1, successfulToolCalls: 1, verification: { status: 'failed' } };
    });
  assert.equal(failed.tasks[0].status, 'failed');
  assert.equal(attempted, true);
  assert.match(await readFile(join(workspace, 'module3.ts'), 'utf8'), /config/);
  const retained = (await refactorOperation({ operation: 'list_recoveries' }, context)).isolations;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].id, failed.tasks[0].isolationRecovery.id);
  assert.equal(await readFile(join(retained[0].path, 'module3.ts'), 'utf8'), '失败改动');
  report.tests.push('失败候选未污染父目录，原始改动可在恢复记录中核对');
  const changes = [];
  for (let index = 0; index < 60; index++) changes.push({ path: `cancel-${index}.ts`, expectedHash: 'missing', content: 'const value = 1;\n'.repeat(15000) });
  const pending = startRefactor(workspace, { operation: 'execute_batch', plan: { id: `cancel-${Date.now()}`, label: '真实取消', changes } });
  pending.cancel();
  const cancelled = await pending.promise;
  assert.equal(cancelled.status, 'rolled_back');
  for (let index = 0; index < 60; index++) await assert.rejects(() => stat(join(workspace, `cancel-${index}.ts`)), { code: 'ENOENT' });
  report.tests.push('原生CLI取消穿透，新增文件无残留');
  report.status = 'passed';
} catch (error) { report.error = String(error); throw error; }
finally { await writeFile(join(evidence, 'refactor-native.json'), JSON.stringify(report, null, 2)); }
console.log(JSON.stringify(report, null, 2));
