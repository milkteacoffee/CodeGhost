import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { runWriteSubAgentIsolated, SubAgentIsolationError } from '../src/api/subAgentIsolation.ts';

const root = await mkdtemp(join(tmpdir(), 'codeghost-candidate-verification-'));
const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;
const ascending = 'module.exports = values => [...values].sort((a, b) => a - b);\n';
const descending = 'module.exports = values => [...values].sort((a, b) => b - a);\n';
const broken = 'module.exports = () => [];\n';
const fingerprint = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const runNode = (path, cwd) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path], { cwd, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', reject);
  child.on('close', exit_code => resolve({ success: exit_code === 0, exit_code, stdout, stderr }));
});

try {
  globalThis.fetch = () => { throw new Error('候选回归禁止网络和模型请求'); };
  for (const scenario of ['self-changing', 'incomplete', 'failing-change', 'stable', 'missing', 'invalid', 'contradictory']) {
    const workspace = join(root, scenario);
    const isolated = join(workspace, 'candidate');
    await mkdir(workspace);
    await writeFile(join(workspace, 'a.cjs'), ascending);
    const isolation = { id: scenario, path: isolated, pathIdentity: `fixture-${scenario}`, paths: ['a.cjs'] };
    const checks = ['read-check.cjs', 'format-check.cjs'].map(path => ({ label: path, cmd: process.execPath,
      args: [path], source: 'fixture' }));
    const finishRequests = [];
    const commandResults = [];
    const grants = new Set();
    let issuedGrants = 0;
    let discoveries = 0;
    const invoke = async (command, args) => {
      if (command === 'begin_run_access') {
        assert.equal(args.request.workspacePath, isolated);
        assert.equal(args.request.executionMode, 'fullauto');
        assert.equal(args.request.accessScope, 'project');
        const grant = (++issuedGrants).toString(16).padStart(64, '0');
        grants.add(grant);
        return grant;
      }
      if (command === 'revoke_run_access') {
        assert.ok(grants.delete(args.grant), '每项检查的授权必须单独撤销');
        return;
      }
      if (command === 'refactor_operation') {
        assert.equal(args.workspacePath, workspace);
        if (args.request.operation === 'begin_isolation') {
          assert.deepEqual(args.request.paths, ['a.cjs']);
          await mkdir(isolated);
          await writeFile(join(isolated, 'a.cjs'), await readFile(join(workspace, 'a.cjs')));
          await writeFile(join(isolated, 'read-check.cjs'), "require('node:assert/strict').deepEqual(require('./a.cjs')([3, 1, 2]), [3, 2, 1]);\n");
          await writeFile(join(isolated, 'format-check.cjs'), ['self-changing', 'failing-change'].includes(scenario)
            ? `require('node:fs').writeFileSync('a.cjs', ${JSON.stringify(broken)});\n${scenario === 'failing-change' ? 'process.exit(2);' : ''}`
            : 'require(\'node:assert/strict\').equal(1, 1);\n');
          return isolation;
        }
        assert.equal(args.request.operation, 'finish_isolation');
        assert.equal(args.request.id, scenario);
        finishRequests.push(args.request);
        if (args.request.commit) await writeFile(join(workspace, 'a.cjs'), await readFile(join(isolated, 'a.cjs')));
        await rm(isolated, { recursive: true });
        return { id: scenario, status: args.request.commit ? 'merged' : 'discarded', cleaned: true,
          ...(args.request.commit ? { batch: { status: 'committed', changed: ['a.cjs'] } } : {}) };
      }
      if (command === 'discover_project_checks') {
        assert.equal(args.workspacePath, isolated);
        discoveries++;
        return checks;
      }
      if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
      if (command === 'discard_command') return;
      assert.equal(command, 'exec_command');
      assert.equal(args.cmd, process.execPath);
      assert.equal(args.cwd, isolated);
      assert.equal(args.workspacePath, isolated);
      assert.ok(grants.has(args.executionMode.grant), '验证命令必须携带本轮项目授权');
      assert.equal(args.trackWorkspaceChanges, true);
      assert.equal(args.args.length, 1);
      assert.ok(checks.some(check => check.args[0] === args.args[0]));
      const before = await fingerprint(join(isolated, 'a.cjs'));
      const result = await runNode(args.args[0], isolated);
      const changed = before !== await fingerprint(join(isolated, 'a.cjs'));
      const complete = scenario !== 'incomplete' || args.args[0] !== 'format-check.cjs';
      result.workspace_changes = { complete, total: changed ? 1 : 0, paths: changed ? ['a.cjs'] : [],
        ...(!complete ? { reason: 'fixture scan incomplete' } : {}) };
      if (args.args[0] === 'format-check.cjs') {
        if (scenario === 'missing') delete result.workspace_changes;
        if (scenario === 'invalid') result.workspace_changes = { paths: ['ghost.cjs'], total: 0, complete: true };
        if (scenario === 'contradictory') result.workspace_changes.reason = 'fixture incomplete scan';
      }
      commandResults.push(result);
      return result;
    };
    globalThis.window = { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } };
    const options = { providerId: 'deepseek', model: 'offline-fixture', apiKey: 'offline', workspacePath: workspace,
      runId: scenario, mode: 'fullauto', subAgentPaths: ['a.cjs'], allowedTools: ['batch_replace'], subAgentVerificationAllowed: true };
    let returned, failure;
    try {
      returned = await runWriteSubAgentIsolated('把排序改为降序', options, async (_instruction, childOptions) => {
        assert.equal(childOptions.workspacePath, isolated);
        await writeFile(join(isolated, 'a.cjs'), descending);
        return { text: '候选已写入', thinking: '', providerId: options.providerId, model: options.model,
          usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0, switched: false,
          toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: true,
          delivery: { required: true, changedPaths: ['a.cjs'] } };
      });
    } catch (error) { failure = error; }
    assert.equal(discoveries, 1);
    assert.equal(commandResults.length, 2, '只运行发现的两项检查，不自动追加复验或模型请求');
    assert.equal(issuedGrants, 2);
    assert.equal(grants.size, 0, '验证结束不遗留执行授权');
    assert.equal(finishRequests.length, 1);
    if (scenario === 'stable') {
      assert.equal(failure, undefined);
      assert.equal(finishRequests[0].commit, true);
      assert.equal(await readFile(join(workspace, 'a.cjs'), 'utf8'), descending);
      assert.equal(returned.verification.status, 'passed');
      assert.equal(returned.mutated, true);
      assert.deepEqual(returned.delivery.changedPaths, ['a.cjs']);
    } else {
      assert.ok(failure instanceof SubAgentIsolationError);
      assert.equal(finishRequests[0].commit, false);
      assert.equal(await readFile(join(workspace, 'a.cjs'), 'utf8'), ascending, '未验证候选不能覆盖父目录');
      assert.equal(failure.result.mutated, false);
      assert.deepEqual(failure.result.delivery.changedPaths, []);
      assert.equal(failure.result.verification.status, scenario === 'failing-change' ? 'failed' : 'not-run');
      assert.deepEqual(failure.result.verification.checks.map(check => check.status),
        scenario === 'failing-change' ? ['not-run', 'failed'] : ['not-run', 'not-run']);
    }
    console.log(`PASS 真实临时文件/Node检查与合成隔离桥：${scenario}`);
  }
} finally {
  globalThis.window = originalWindow;
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
