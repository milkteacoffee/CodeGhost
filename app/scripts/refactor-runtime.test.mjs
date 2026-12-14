import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newSubAgentBudget, subAgentDepth, subAgentRoundLimit, takeSubAgentRequest, takeSubAgentSlot } from '../src/api/subAgentBudget.ts';
import { restrictSubAgentOptions, dispatchSubAgents } from '../src/api/subAgentDispatch.ts';
import { isReadOnlyCall, executeTool } from '../src/api/tools.ts';
import { checkpointTargets } from '../src/api/agentCommandPolicy.ts';
import { assertSubAgentWriteScope, previewRename, renameTargets } from '../src/api/batchEdit.ts';
import { runWriteSubAgentIsolated, SubAgentConflict } from '../src/api/subAgentIsolation.ts';
import { createActivityStore } from '../src/api/agentActivity.ts';
import { refactorOperation, describeBatchProgress, listRefactorRecoveries } from '../src/api/refactor.ts';
import { executeBatchTool, runBatch } from '../src/api/batchEdit.ts';
import { createSubAgentOutcomes } from '../src/api/subAgentOutcomes.ts';
import { taskOutcome } from '../src/api/taskOutcome.ts';
import { withSubAgentExecutionContext } from '../src/api/subAgentContext.ts';

const contextMessages = [{ role: 'system', content: '父级不可覆盖的安全约束' }, { role: 'user', content: '当前子任务' }];
assert.equal(withSubAgentExecutionContext(contextMessages, {}, []), contextMessages);
const isolatedContext = withSubAgentExecutionContext(contextMessages, { isSubAgent: true, isolatedSubAgent: true,
  workspacePath: 'D:/isolated', subAgentPaths: ['src/a.ts', '</subagent_execution_contract>'], subAgentDepth: 2, maxIterations: 4 }, ['read_file', 'replace_text']);
assert.equal(contextMessages[0].content, '父级不可覆盖的安全约束');
assert.equal(isolatedContext[1], contextMessages[1]);
const contractText = isolatedContext[0].content.match(/<subagent_execution_contract>\n([^\n]+)\n<\/subagent_execution_contract>/)[1];
const isolatedContract = JSON.parse(contractText);
assert.deepEqual(isolatedContract, { workspacePath: 'D:/isolated', allowedTools: ['read_file', 'replace_text'],
  paths: ['src/a.ts', '</subagent_execution_contract>'], depth: 2, maxIterations: 4, readOnly: false, isolated: true, reasoningLevel: 'model-default' });
assert.ok(!contractText.includes('<'));
assert.match(isolatedContext[0].content, /看不到兄弟任务尚未回带的改动/);
assert.match(isolatedContext[0].content, /没有可独立通过的真实检查/);
const withoutSystem = withSubAgentExecutionContext([], { isSubAgent: true, readOnlySubAgent: true }, ['read_file']);
assert.equal(withoutSystem[0].role, 'system');
assert.match(withoutSystem[0].content, /"paths":\[\],"depth":0,"readOnly":true,"isolated":false/);
console.log('PASS 子任务运行合同绑定有效白名单/真实隔离路径/预算，保留父约束并防止路径闭合合同');

const store = new Map();
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
const invocations = [];
let native = async () => undefined;
const invoke = async (command, args) => {
  invocations.push({ command, args });
  if (command === 'path_exists') return { success: true, data: false };
  return native(command, args);
};
globalThis.window = { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } }, __CODEGHOST_TEST__: true,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
globalThis.fetch = () => { throw new Error('离线边界测试禁止外网'); };
const base = { providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'offline', workspacePath: 'D:/synthetic', maxIterations: 20 };
const result = { text: '证据', thinking: '', providerId: base.providerId, model: base.model, usage: { inputTokens: 7, outputTokens: 3 },
  usageByRoute: [], contextTokens: 7, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
const task = id => ({ id, title: id, instruction: id });
for (const invalid of [-1, 3, 1.5, NaN]) assert.throws(() => subAgentDepth(invalid));
assert.deepEqual([0, 1, 2].map(depth => subAgentRoundLimit(depth, 20)), [20, 8, 4]);
const first = restrictSubAgentOptions(base);
const second = restrictSubAgentOptions(first);
assert.ok(first.allowedTools.includes('dispatch_subagents'));
assert.ok(!second.allowedTools.includes('dispatch_subagents'));
assert.equal(second.maxIterations, 4);
assert.throws(() => restrictSubAgentOptions(second), /深度/);
assert.throws(() => restrictSubAgentOptions(first, true), /只读/);
const budget = newSubAgentBudget(20);
const releases = Array.from({ length: 8 }, () => takeSubAgentSlot(budget, true));
assert.throws(() => takeSubAgentSlot(budget, true), /并发/);
releases.push(...Array.from({ length: 4 }, () => takeSubAgentSlot(budget, false)));
assert.throws(() => takeSubAgentSlot(budget, false), /并发/);
releases.forEach(release => { release(); release(); });
assert.deepEqual([budget.active, budget.writers], [0, 0]);
for (let count = 0; count < budget.maximumRequests; count++) takeSubAgentRequest(budget);
assert.throws(() => takeSubAgentRequest(budget), /耗尽/);
console.log('PASS 全树12/8并发、96请求、depth2、8/4轮边界');

assert.equal(isReadOnlyCall({ name: 'rename_symbol', arguments: { dry_run: true } }), true);
assert.equal(isReadOnlyCall({ name: 'rename_symbol', arguments: {} }), false);
assert.equal(isReadOnlyCall({ name: 'dispatch_subagents', arguments: { tasks: [task('read')] } }), true);
assert.equal(isReadOnlyCall({ name: 'dispatch_subagents', arguments: { tasks: [{ ...task('write'), paths: ['a.ts'] }] } }), false);
assert.deepEqual(checkpointTargets({ name: 'batch_replace', arguments: { edits: [{ path: 'a.ts' }, { path: 'a.ts' }, { path: 'b.ts' }] } }), ['a.ts', 'b.ts']);
assert.throws(() => assertSubAgentWriteScope({ name: 'write_file', arguments: {} }, ['b.ts'], ['a.ts']), /范围/);
assert.throws(() => assertSubAgentWriteScope({ name: 'create_dir', arguments: { path: '../outside' } }, [], ['a.ts']), /范围|路径/);
assertSubAgentWriteScope({ name: 'create_dir', arguments: { path: 'src' } }, [], ['src/a.ts']);
await assert.rejects(() => renameTargets({ name: 'rename_symbol', arguments: {} }, { workspacePath: base.workspacePath }), /dry_run/);
const { saveAgentSettings, getAgentSettings } = await import('../src/api/agentSettings.ts');
saveAgentSettings({ ...getAgentSettings(), languageServers: [{ id: 'ts', name: 'TS', command: 'server', args: '', extensions: '.ts', enabled: true }] });
native = async (command, args) => {
  if (command === 'lsp_references') {
    assert.equal(args.request.require_complete, true);
    return [{ relative_path: 'a.ts', line: 1, column: 7, preview: 'not sent', semantic: true, server_name: 'TS' }];
  }
  assert.deepEqual(args.request.request.semantic_locations, [{ relative_path: 'a.ts', line: 1, column: 7 }]);
  return { id: 'preview', confidence: 'semantic', files: ['a.ts'] };
};
await previewRename({ old_name: 'config', new_name: 'settings', path: 'a.ts', line: 1, column: 7 }, { workspacePath: base.workspacePath });
native = async () => { throw new Error('LSP截断'); };
await assert.rejects(() => previewRename({ old_name: 'a', new_name: 'b', path: 'a.ts', line: 1, column: 1 }, { workspacePath: base.workspacePath }), /LSP截断/);
console.log('PASS 动态读写分类、文件范围、前置预览与完整LSP拒绝');

await assert.rejects(() => previewRename({ old_name: 'a', new_name: 'b', include_comments: 'false' }, { workspacePath: base.workspacePath }), /布尔/);
await assert.rejects(() => previewRename({}, { workspacePath: base.workspacePath }), /标识符/);
assert.deepEqual(await renameTargets({ name: 'rename_symbol', arguments: { dry_run: true } }, { workspacePath: base.workspacePath }), []);
assert.deepEqual(await renameTargets({ name: 'batch_replace', arguments: {} }, { workspacePath: base.workspacePath }), []);
assertSubAgentWriteScope({ name: 'write_file', arguments: {} }, ['a.ts']);
await assert.rejects(() => refactorOperation({}, { workspacePath: ' ' }), /工作区/);
await assert.rejects(() => refactorOperation({}, { workspacePath: base.workspacePath, signal: AbortSignal.abort() }));
saveAgentSettings({ ...getAgentSettings(), languageServers: [] });
native = async (_command, args) => args.request.operation === 'rename_targets' ? ['a.ts']
  : args.request.operation === 'rename_preview' ? { id: 'preview', files: ['a.ts'] }
  : { status: args.request.label === 'failed' ? 'rolled_back' : 'committed', changed: ['a.ts'], reverted: [], error: args.request.label === 'failed' ? '写入失败' : undefined };
assert.equal((await executeBatchTool({ name: 'rename_symbol', arguments: { old_name: 'a', new_name: 'b', dry_run: true } }, { workspacePath: base.workspacePath })).success, true);
assert.equal((await executeBatchTool({ name: 'rename_symbol', arguments: { old_name: 'a', new_name: 'b', preview_id: 'preview', allow_syntactic: true } }, { workspacePath: base.workspacePath })).success, true);
assert.equal((await executeBatchTool({ name: 'batch_replace', arguments: { label: 'failed', edits: [] } }, { workspacePath: base.workspacePath })).success, false);
assert.equal((await runBatch({ id: 'batch', label: 'test', changes: [] }, { workspacePath: base.workspacePath })).status, 'committed');
await listRefactorRecoveries(base.workspacePath);
for (const phase of ['applying', 'rolling_back', 'committed']) assert.ok(describeBatchProgress({ phase, id: 'batch', label: '测试', completed: 1, total: 2 }).includes('2'));
let activeOperations = 0;
let maximumOperations = 0;
native = async () => {
  maximumOperations = Math.max(maximumOperations, ++activeOperations);
  await new Promise(resolve => setTimeout(resolve, 15));
  activeOperations--;
  return { status: 'committed' };
};
await Promise.all(Array.from({ length: 3 }, () => refactorOperation({}, { workspacePath: base.workspacePath })));
assert.equal(maximumOperations, 1);
const cancellation = new AbortController();
let cancelDelivered = false;
native = async command => {
  if (command === 'cancel_refactor') { cancelDelivered = true; return true; }
  cancellation.abort();
  await new Promise(resolve => setTimeout(resolve, 5));
  return { status: 'rolled_back' };
};
assert.equal((await refactorOperation({}, { workspacePath: base.workspacePath, signal: cancellation.signal })).status, 'rolled_back');
assert.equal(cancelDelivered, true);
console.log('PASS 批次队列串行、取消递送、预览参数及回退结果合同');

const isolation = { id: 'sub-1', path: 'D:/isolated', pathIdentity: 'identity', paths: ['a.ts'] };
let finishes = [];
let outcome = { id: isolation.id, status: 'merged', cleaned: true, batch: { status: 'committed', changed: ['a.ts'] } };
native = async (command, args) => {
  assert.equal(command, 'refactor_operation');
  if (args.request.operation === 'begin_isolation') return isolation;
  finishes.push(args.request);
  return args.request.commit ? outcome : { id: isolation.id, status: 'discarded', cleaned: true };
};
const writeOptions = { ...base, subAgentPaths: ['a.ts'], mode: 'fullauto' };
const successful = await runWriteSubAgentIsolated('write', writeOptions, async (_instruction, options) => {
  assert.equal(options.workspacePath, isolation.path); assert.equal(options.workspaceLease, undefined);
  return { ...result, mutated: true, verification: { status: 'passed' } };
});
assert.equal(successful.mutated, true);
finishes = [];
await assert.rejects(() => runWriteSubAgentIsolated('unverified', writeOptions, async () => ({ ...result, mutated: true })), /未验证|验证/);
assert.equal(finishes.length, 1); assert.equal(finishes[0].commit, false);
outcome = { ...outcome, status: 'conflict', batch: undefined, error: '前像冲突' };
await assert.rejects(() => runWriteSubAgentIsolated('conflict', writeOptions, async () => result), SubAgentConflict);
finishes = [];
await assert.rejects(() => runWriteSubAgentIsolated('throw', writeOptions, async () => { throw new Error('child failure'); }), /child failure/);
assert.equal(finishes.length, 1); assert.equal(finishes[0].commit, false);
const cancel = new AbortController(); finishes = [];
await assert.rejects(() => runWriteSubAgentIsolated('cancel', { ...writeOptions, signal: cancel.signal }, async () => { cancel.abort(); return result; }));
assert.equal(finishes.length, 1); assert.equal(finishes[0].commit, false);
console.log('PASS 隔离工作区、失败清理、取消与冲突不冒充完成');

let reachedGrandchild;
const reached = new Promise(resolve => { reachedGrandchild = resolve; });
const controller = new AbortController();
const treeBudget = newSubAgentBudget();
const nested = dispatchSubAgents([task('child')], { ...base, signal: controller.signal, subAgentBudget: treeBudget },
  async (_instruction, options) => {
    const children = await dispatchSubAgents([task('grandchild')], options, async (_child, inner) => {
      assert.equal(inner.subAgentDepth, 2); assert.ok(!inner.allowedTools.includes('dispatch_subagents'));
      reachedGrandchild();
      await new Promise(resolve => inner.signal.addEventListener('abort', resolve, { once: true }));
      inner.signal.throwIfAborted(); return result;
    });
    assert.equal(children.tasks[0].status, 'cancelled'); return result;
  });
await reached; controller.abort();
assert.equal((await nested).tasks[0].status, 'cancelled');
assert.equal(treeBudget.active, 0); assert.equal(treeBudget.writers, 0);
console.log('PASS 祖父取消穿透两层且释放全部运行槽');

const activity = createActivityStore();
const handle = activity.begin('test', base.workspacePath);
handle.batchProgress({ id: 'batch', label: '重命名', phase: 'applying', completed: 8, total: 15 });
handle.toolFinished({ name: 'batch_replace', arguments: {} }, { success: false, result: { status: 'rolled_back', reverted: Array(10).fill('file') } });
const serialized = JSON.stringify(activity);
assert.ok(serialized);
const toolResult = await executeTool({ name: 'batch_replace', arguments: { edits: [], label: '' } });
assert.equal(toolResult.success, false);
console.log('PASS 批次进度接线及缺少工作区拒绝');

const { verifyIsolatedCandidate } = await import('../src/api/subAgentVerification.ts');
const verificationBase = fileURLToPath(new URL('../.dgb-local/refactor-runtime/', import.meta.url));
await mkdir(verificationBase, { recursive: true });
const verificationRoot = await mkdtemp(join(verificationBase, 'case-'));
try {
  const verificationOptions = { ...writeOptions, workspacePath: verificationRoot, subAgentVerificationAllowed: true, allowedTools: ['batch_replace'] };
  const candidate = () => ({ ...result, mutated: true });
  let checks = [{ label: 'fixture', cmd: process.execPath, args: ['verify.cjs'], source: 'fixture' }];
  let verificationCommands = 0;
  let verificationExit = 0;
  let verificationMutates = false;
  let verificationChanges = (_args, observed) => observed;
  await writeFile(join(verificationRoot, 'a.ts'), 'export const original = true;');
  const snapshot = async () => {
    const entries = await readdir(verificationRoot, { withFileTypes: true });
    const files = await Promise.all(entries.map(async entry => {
      assert.equal(entry.isFile(), true);
      return [entry.name, createHash('sha256').update(await readFile(join(verificationRoot, entry.name))).digest('hex')];
    }));
    return new Map(files);
  };
  native = async (command, args) => {
    if (command === 'discover_project_checks') { assert.equal(args.workspacePath, verificationRoot); return checks; }
    if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
    if (command === 'discard_command') return;
    if (command === 'exec_command') {
      assert.equal(args.cmd, process.execPath);
      assert.equal(args.cwd, verificationRoot);
      assert.equal(args.workspacePath, verificationRoot);
      assert.equal(args.trackWorkspaceChanges, true);
      assert.ok(checks.some(check => check.args[0] === args.args[0]));
      const mutation = verificationMutates && args.args[0] === 'types.cjs'
        ? "require('node:fs').writeFileSync('a.ts', 'export const changed = true;');" : '';
      await writeFile(join(verificationRoot, args.args[0]), mutation + 'process.exitCode = ' + verificationExit + ';');
      const before = await snapshot();
      const execution = spawnSync(args.cmd, args.args, { cwd: args.cwd, encoding: 'utf8', windowsHide: true });
      assert.equal(execution.error, undefined);
      const after = await snapshot();
      const paths = [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).sort();
      const observed = { complete: true, total: paths.length, paths };
      verificationCommands++;
      return { success: execution.status === 0, exit_code: execution.status, stdout: execution.stdout, stderr: execution.stderr,
        workspace_changes: typeof verificationChanges === 'function' ? verificationChanges(args, observed) : verificationChanges };
    }
    return undefined;
  };
  assert.equal((await verifyIsolatedCandidate(candidate(), verificationOptions)).verification.status, 'passed');
  assert.equal(verificationCommands, 1);
  verificationExit = 1;
  assert.equal((await verifyIsolatedCandidate(candidate(), verificationOptions)).verification.status, 'failed');
  const previousFailure = { ...candidate(), verification: { status: 'failed' } };
  assert.equal(await verifyIsolatedCandidate(previousFailure, verificationOptions), previousFailure);
  assert.equal(verificationCommands, 2);
  await assert.rejects(() => verifyIsolatedCandidate(candidate(), { ...verificationOptions,
    permissionPolicy: { version: 1, deny: [{ tool: 'exec_command' }], allow: [], ask: [] } }), /拒绝|禁止/);
  const rejectedVerification = await verifyIsolatedCandidate(candidate(), { ...verificationOptions,
    permissionPolicy: { version: 1, deny: [], allow: [], ask: [{ tool: 'exec_command' }] }, onApprovalRequest: async () => 'deny' });
  assert.equal(rejectedVerification.rejectedCalls, 1);
  assert.equal(verificationCommands, 2);
  await assert.rejects(() => verifyIsolatedCandidate(candidate(), { ...verificationOptions, signal: AbortSignal.abort() }));
  for (const empty of [[], Array(5).fill(checks[0])]) {
    checks = empty;
    assert.equal((await verifyIsolatedCandidate(candidate(), verificationOptions)).verification.status, 'not-run');
  }
  assert.equal(verificationCommands, 2);
  console.log('PASS migrate宿主验证遵守权限、取消、检查上限且不掩盖失败');

  checks = ['test', 'types'].map(label => ({ label, cmd: process.execPath, args: [`${label}.cjs`], source: 'fixture' }));
  verificationExit = 0;
  verificationMutates = true;
  const selfChangingCandidate = await verifyIsolatedCandidate(candidate(), verificationOptions);
  assert.equal(selfChangingCandidate.verification.status, 'not-run', '退出0的候选检查改动文件后，不能认证修改后的内容');
  assert.deepEqual(selfChangingCandidate.verification.checks.map(check => check.status), ['not-run', 'not-run'], '后执行的检查改文件也必须使前一项通过失效');
  verificationMutates = false;
  for (const change of [undefined, null, { complete: false, total: 0, paths: [], reason: 'fixture scan incomplete' },
    { complete: true, total: 1, paths: ['a.ts'] },
    { complete: true, total: 0, paths: ['a.ts'] },
    { complete: true, total: 0, paths: [], reason: 'fixture incomplete scan' }]) {
    verificationChanges = change;
    const pending = await verifyIsolatedCandidate(candidate(), verificationOptions);
    assert.equal(pending.verification.status, 'not-run');
    assert.equal(taskOutcome(pending).incomplete, true);
  }
  verificationChanges = (_args, observed) => observed;
  const stableCandidate = await verifyIsolatedCandidate(candidate(), verificationOptions);
  assert.equal(stableCandidate.verification.status, 'passed');
  assert.deepEqual(stableCandidate.verification.checks.map(check => check.status), ['passed', 'passed']);
  verificationExit = 1;
  verificationChanges = { complete: false, total: 1, paths: ['a.ts'] };
  assert.equal((await verifyIsolatedCandidate(candidate(), verificationOptions)).verification.status, 'failed', '命令真实失败不能被扫描不完整降成待验证');
  console.log('PASS 隔离候选自修改/不完整扫描须复查、旧通过失效、稳定检查恢复及真实失败保留');
} finally {
  assert.equal(dirname(verificationRoot), verificationBase.replace(/[\\/]$/, ''));
  await rm(verificationRoot, { recursive: true, force: true });
}

saveAgentSettings({ ...getAgentSettings(), languageServers: [], autoVerifyAfterEdits: false });
const { runAgent } = await import('../src/api/agent.ts');
native = async command => command === 'read_file' ? { success: true, data: 'export const evidence = true;' } : command === 'read_project_file' ? { success: true, data: '' } : undefined;
const counters = { root: 0, child: 0, grandchild: 0 };
let requests = 0;
const shared = newSubAgentBudget(20);
function stream(content, calls = []) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content, tool_calls: calls.map((call, index) => ({ index, id: `call-${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  const names = body.tools?.map(tool => tool.function.name) || [];
  const last = body.messages.findLast(message => message.role === 'user')?.content || '';
  const group = String(last).includes('grandchild-request') ? 'grandchild' : String(last).includes('child-request') ? 'child' : 'root';
  const count = ++counters[group];
  if (group === 'grandchild') {
    assert.ok(!names.includes('dispatch_subagents'));
    return count === 1 ? stream('', [{ name: 'read_file', arguments: { path: 'evidence.ts' } }]) : stream('孙任务证据');
  }
  if (count === 1) return stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [{ ...task(group), instruction: `${group === 'root' ? 'child' : 'grandchild'}-request` }] } }]);
  return stream('核查完毕');
};
const production = await runAgent('root-request', { ...base, subAgentBudget: shared, onModelRequest: () => { requests++; } });
assert.equal(Boolean(production.planIncomplete), false);
assert.equal(shared.requests, 4, '子2轮+孙2轮，不能重复扣祖先预算');
assert.equal(requests, 6);
console.log('PASS 生产嵌套模型请求不重复计费、不超深度、结果回灌');

for (const complete of [true, false]) {
  let rounds = 0;
  globalThis.fetch = async () => {
    rounds++;
    return complete && rounds === 4 ? stream('已核查四个步骤，完成。')
      : stream('', [{ name: 'read_file', arguments: { path: `step${rounds}.ts` } }]);
  };
  native = async command => command === 'read_file' ? `synthetic-${rounds}` : undefined;
  const bounded = await runAgent('核查文件', { ...base, isSubAgent: true, readOnlySubAgent: true,
    subAgentDepth: 2, maxIterations: 4, subAgentBudget: newSubAgentBudget(20), allowedTools: ['read_file'] });
  assert.equal(rounds, 4);
  assert.equal(bounded.budgetExhausted, !complete);
}
console.log('PASS 最后一轮正常总结不误判耗尽，最后一轮仍调用工具则保持未完成');

const recovery = createSubAgentOutcomes();
const failedSpecification = { ...task('repair'), workspacePath: base.workspacePath, status: 'failed', instruction: '核对src/a.ts', paths: ['src/a.ts'] };
recovery.observe([failedSpecification]);
assert.equal(recovery.incomplete(), true);
recovery.observe([{ ...failedSpecification, status: 'completed' }]);
assert.equal(recovery.incomplete(), true);
recovery.observe([{ ...failedSpecification, instruction: '只做另一件事', status: 'completed', result }]);
assert.equal(recovery.incomplete(), true);
recovery.observe([{ ...failedSpecification, status: 'completed', result }]);
assert.equal(recovery.incomplete(), true);
recovery.observe([{ ...failedSpecification, status: 'completed', result: { ...result, toolCalls: 1, successfulToolCalls: 1 } }]);
assert.equal(recovery.incomplete(), true, '另一个首次无证据的任务也必须保留');
recovery.observe([{ ...failedSpecification, instruction: '只做另一件事', status: 'completed', result: { ...result, toolCalls: 1, successfulToolCalls: 1 } }]);
assert.equal(recovery.incomplete(), false);
let parentCalls = 0;
let childCalls = 0;
native = async command => command === 'read_file' ? { success: true, data: 'synthetic' } : undefined;
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  const isChild = body.messages.some(message => message.role === 'system' && String(message.content).includes('你是受限子Agent'));
  if (isChild) {
    childCalls++;
    return childCalls <= 5 ? stream('', [{ name: 'read_file', arguments: { path: `retry-${childCalls}.ts` } }]) : stream('真实重试已核对完成');
  }
  parentCalls++;
  return parentCalls <= 2 ? stream('', [{ name: 'dispatch_subagents', arguments: { tasks: [task('same-specification')] } }]) : stream('已完成');
};
const recovered = await runAgent('验证受限重试', { ...base, maxIterations: 4, subAgentBudget: newSubAgentBudget(20) });
assert.equal(Boolean(recovered.planIncomplete), false);
assert.equal(childCalls, 6);
assert.equal(recovered.usage.inputTokens, 9 * 7);
console.log('PASS 同规格真实重试成功可关闭旧失败，改指令/无结果/口头总结均不可洗白');

const deliveryFailure = new AbortController();
native = async command => {
  if (command === 'cancel_refactor') throw new Error('取消传输失败');
  deliveryFailure.abort();
  return { status: 'committed', changed: ['a.ts'], reverted: [], conflicts: [] };
};
const committedDespiteCancellation = await executeBatchTool({ name: 'batch_replace', arguments: { edits: [], label: 'race' } },
  { workspacePath: base.workspacePath, signal: deliveryFailure.signal });
assert.equal(committedDespiteCancellation.success, false);
assert.equal(committedDespiteCancellation.result.status, 'committed');
assert.deepEqual(committedDespiteCancellation.result.changed, ['a.ts']);
const finishCancellation = new AbortController();
let discardAttempts = 0;
native = async (command, args) => {
  if (command === 'cancel_refactor') throw new Error('取消传输失败');
  if (args.request.operation === 'begin_isolation') return isolation;
  if (!args.request.commit) discardAttempts++;
  finishCancellation.abort();
  return { id: isolation.id, status: 'merged', cleaned: true, batch: { status: 'committed', changed: ['a.ts'] } };
};
await assert.rejects(() => runWriteSubAgentIsolated('finish-race', { ...writeOptions, signal: finishCancellation.signal },
  async () => ({ ...result, mutated: true, verification: { status: 'passed' } })), error => {
  assert.equal(error.result.mutated, true);
  assert.equal(error.result.usage.inputTokens, 7);
  assert.match(error.message, /取消请求未送达/);
  return true;
});
assert.equal(discardAttempts, 0);
console.log('PASS 取消递送失败不丢失实际提交/费用结果，不重复清理已结束隔离');
