import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, access, lstat, readdir } from 'node:fs/promises';
import { fixtureVersion } from './workspace-version-fixture';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { PlanBlock, Session } from '../data/types';
import { VERIFICATION_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT, PREVIEW_CONTINUE_PROMPT, DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT } from '../api/taskCompletion';
import { prepareSessionTurn } from '../api/sessionTurn';
import { createDeliveryTracker, deliverySummary, requiresWorkspaceDelivery, updateDeliveryRequirement } from '../api/taskDelivery';
import { taskOutcome, projectTaskCompletion, taskInterruption } from '../api/taskOutcome';
import type { AgentOptions, AgentRunResult } from '../api/agentTypes';
import { collectTaskArtifacts } from '../api/artifacts';
import { primaryOpenArtifact } from '../api/artifactOpen';
import { loadPreview } from '../api/artifactPreview';
import { createActivityStore } from '../api/agentActivity';

for (const request of ['编写一个基础的排序算法', '继续开发下一个版本', '优化界面UI', '写一份设计文档到项目里', '只修改代码库里的排序函数', '把按钮改成禁用状态', 'Build a sorting module', 'Can you fix the sort function?', '先分析问题，然后修复排序函数']) {
  assert.equal(requiresWorkspaceDelivery(request), true, request);
}
for (const request of ['解释如何实现排序算法', '只给我代码', '写一个排序算法示例', '不要修改文件', '算法写出来，不要保存文件', '实现这个算法，但不要写文件，直接在聊天里给代码', 'How do I create a sorting algorithm?', 'Can you explain how to write quicksort?', 'review the fix', '给我一个思路', '说明\n```js\ncreate(file)\n```']) {
  assert.equal(requiresWorkspaceDelivery(request), false, request);
}
assert.equal(updateDeliveryRequirement(true, '为什么选择这个算法？'), true, '补充问题不能取消原交付要求');
assert.equal(updateDeliveryRequirement(true, '改为只给我代码，不要保存'), false);
assert.equal(updateDeliveryRequirement(false, '现在保存到 sort.mjs'), true);

const tracker = createDeliveryTracker();
for (const [name, args, result] of [
  ['read_file', { path: 'sort.mjs' }, { success: true, result: 'code' }],
  ['create_dir', { path: 'empty' }, { success: true }],
  ['git_commit', {}, { success: true }],
  ['write_file', { path: 'failed.mjs' }, { success: false }],
  ['write_file', { path: 'unchanged.mjs' }, { success: true, changed: false }],
  ['replace_text', { path: 'unchanged-replace.mjs' }, { success: true, changed: false, result: 'Replaced 1 occurrence(s)' }],
  ['write_binary_file', { path: 'unchanged.bin' }, { success: true, changed: false }],
  ['write_file', { path: 'unconfirmed.mjs' }, { success: true }],
  ['write_binary_file', { path: 'unconfirmed.bin' }, { success: true, result: { sha256: 'f'.repeat(64) } }],
  ['replace_text', { path: 'unconfirmed-replace.mjs' }, { success: true, result: 'Replaced 1 occurrence(s)' }],
  ['write_file', { path: 'cancelled.mjs' }, { success: true, result: { cancelled: true } }],
  ['replace_text', { path: 'zero.mjs' }, { success: true, result: 'Replaced 0 occurrence(s) in zero.mjs' }],
  ['batch_replace', {}, { success: true, result: { status: 'rolled_back', changed: ['rolled.mjs'] } }],
  ['exec_command', {}, { success: true, result: { exit_code: 0, workspace_changes: { complete: false, total: 1, paths: ['unknown.mjs'] } } }],
  ['dispatch_subagents', {}, { success: true, result: { mutatedTasks: ['a'], tasks: [{ id: 'a', status: 'completed', paths: ['declared.mjs'] }] } }],
  ['mcp_call_tool', {}, { success: true, result: { succeeded: [{ path: 'invented.png' }] } }],
] as const) tracker.observe({ name, arguments: args }, result);
assert.deepEqual(tracker.snapshot(true).changedPaths, []);
tracker.observe({ name: 'write_file', arguments: { path: 'src\\sort.mjs' } }, { success: true, changed: true, fileChange: { path: 'src/sort.mjs', existedBefore: false } });
tracker.observe({ name: 'replace_text', arguments: { path: 'src/sort.mjs' } }, { success: true, changed: true, result: 'Replaced 1 occurrence(s)' });
assert.deepEqual(tracker.snapshot(true).changedPaths, ['src/sort.mjs']);
tracker.observe({ name: 'delete_file', arguments: { path: 'src/sort.mjs' } }, { success: true });
assert.deepEqual(tracker.snapshot(true).changedPaths, [], '本轮新建后删除不能保留文件交付记录');
const existingFile = createDeliveryTracker();
existingFile.observe({ name: 'write_file', arguments: { path: 'existing.mjs' } }, { success: true, changed: true, fileChange: { path: 'existing.mjs', existedBefore: true } });
existingFile.observe({ name: 'delete_file', arguments: { path: 'existing.mjs' } }, { success: true });
assert.deepEqual(existingFile.snapshot(true).changedPaths, ['existing.mjs'], '已有文件修改后删除仍是有效变更');
const resumedCreate = createDeliveryTracker({ required: true, changedPaths: ['new.mjs'], createdPaths: ['new.mjs'] });
resumedCreate.observe({ name: 'delete_file', arguments: { path: 'new.mjs' } }, { success: true });
assert.deepEqual(resumedCreate.snapshot(true).changedPaths, [], '新建证据在续做后仍能抵消删除');
const legacyWrite = createDeliveryTracker();
legacyWrite.observe({ name: 'write_file', arguments: { path: 'unknown.mjs' } }, { success: true });
legacyWrite.observe({ name: 'delete_file', arguments: { path: 'unknown.mjs' } }, { success: true });
assert.deepEqual(legacyWrite.snapshot(true).changedPaths, ['unknown.mjs'], '旧结果缺少基线时不猜测为新建');
for (const [name, report] of [
  ['batch_replace', { status: 'committed', changed: ['batch.mjs'] }],
  ['exec_command', { exit_code: 0, workspace_changes: { complete: true, total: 1, paths: ['shell.mjs'] } }],
  ['dispatch_subagents', { tasks: [{ status: 'completed', delivery: { changedPaths: ['merged.mjs'] } }] }],
  ['generate_image', { succeeded: [{ path: 'image.png' }] }],
] as const) tracker.observe({ name, arguments: {} }, { success: true, result: report });
assert.deepEqual(tracker.snapshot(true).changedPaths, ['batch.mjs', 'shell.mjs', 'merged.mjs', 'image.png']);
const required = { required: true, changedPaths: [] };
assert.equal(taskOutcome({ rejectedCalls: 0, delivery: required, verification: { status: 'passed' } }).label, '尚未交付');
assert.equal(deliverySummary(required), '尚未交付 · 本轮未确认文件变更');
assert.equal(deliverySummary({ required: true, changedPaths: ['sort.mjs'] }), '1 项文件变更 · 待验证');
assert.equal(deliverySummary({ required: true, changedPaths: ['sort.mjs'] }, { status: 'failed' }), '1 项文件变更 · 验证失败');
assert.equal(deliverySummary({ required: true, changedPaths: ['sort.mjs'] }, { status: 'passed' }), '1 项文件变更 · 验证通过');

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
const workspace = await mkdtemp(join(tmpdir(), 'codeghost-delivery-'));
const pathFor = (path: string) => {
  const target = resolve(workspace, path);
  const rel = relative(workspace, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('fixture path escaped');
  return target;
};
const snapshot = async (paths: string[]) => ({ workspaceIdentity: workspace, files: await Promise.all(paths.map(async path => ({
  path, fingerprint: await readFile(pathFor(path)).then(content => `sha256:${createHash('sha256').update(content).digest('hex')}`, error => {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }),
}))) });
let failWrite = false;
let unconfirmedWrite = false;
let failVerificationOnce = false;
let failOrdinary = false;
let requiredTest = 'sort.test.mjs';
async function currentVersion() {
  const files = new Map<string, string>();
  for (const entry of await readdir(workspace, { withFileTypes: true })) {
    if (entry.isFile()) files.set(entry.name, (await readFile(pathFor(entry.name))).toString('base64'));
  }
  return fixtureVersion(files);
}
const nativeCalls: string[] = [];
const invoke = async (command: string, args: any = {}) => {
  nativeCalls.push(command);
  switch (command) {
    case 'get_api_key': return 'fixture-key';
    case 'workspace_code_version': return currentVersion();
    case 'discover_project_check_report': return { checks: [{ label: '行为检查', cmd: process.execPath, args: [requiredTest] }], unavailable: [] };
    case 'capture_task_snapshot': return snapshot(args.paths);
    case 'verify_task_snapshot': assert.deepEqual(args.snapshot, await snapshot(args.snapshot.files.map((file: any) => file.path))); return;
    case 'guarded_task_edit': {
      assert.ok(args.allowedPaths.includes(args.arguments.path));
      assert.deepEqual(args.snapshot, await snapshot(args.snapshot.files.map((file: any) => file.path)));
      if (args.tool === 'write_file') await writeFile(pathFor(args.arguments.path), args.arguments.content);
      else if (args.tool === 'delete_file') await rm(pathFor(args.arguments.path));
      else throw new Error(`unexpected guarded fixture edit: ${args.tool}`);
      return snapshot(args.snapshot.files.map((file: any) => file.path));
    }
    case 'create_checkpoint': return { runId: args.runId, createdAt: new Date().toISOString(), label: args.label, fileCount: args.paths.length, paths: args.paths, totalBytes: 0 };
    case 'path_exists': return { success: true, data: await access(pathFor(args.path)).then(() => true, () => false) };
    case 'read_file': return { success: true, data: await readFile(pathFor(args.path), 'utf8') };
    case 'create_dir': await mkdir(pathFor(args.path), { recursive: true }); return { success: true };
    case 'write_file': {
      if (failWrite) return { success: false, error: 'fixture write failed' };
      const before = await snapshot([args.path]);
      await writeFile(pathFor(args.path), args.content);
      const after = await snapshot([args.path]);
      return { success: true, changed: unconfirmedWrite ? undefined : before.files[0].fingerprint !== after.files[0].fingerprint };
    }
    case 'write_binary_file': {
      const before = await snapshot([args.path]);
      const bytes = Buffer.from(args.contentBase64, 'base64');
      await writeFile(pathFor(args.path), bytes);
      const fingerprint = (await snapshot([args.path])).files[0].fingerprint;
      return { success: true, data: { path: args.path, bytes: bytes.length, sha256: fingerprint.slice(7), fingerprint,
        changed: before.files[0].fingerprint !== fingerprint } };
    }
    case 'replace_text': {
      const original = await readFile(pathFor(args.path), 'utf8');
      assert.ok(args.oldText && original.includes(args.oldText));
      const content = args.replaceAll ? original.split(args.oldText).join(args.newText) : original.replace(args.oldText, args.newText);
      await writeFile(pathFor(args.path), content);
      return { success: true, data: args.replaceAll ? original.split(args.oldText).length - 1 : 1, changed: content !== original };
    }
    case 'delete_file': await rm(pathFor(args.path)); return { success: true };
    case 'refactor_operation': {
      assert.equal(args.workspacePath, workspace);
      assert.equal(args.request.operation, 'batch_replace', 'fixture 只允许这一批精确替换');
      const prepared: Array<{ path: string; content: string }> = [];
      for (const edit of args.request.edits) {
        assert.ok(['batch-a.mjs', 'batch-b.mjs'].includes(edit.path));
        const before = await readFile(pathFor(edit.path), 'utf8');
        assert.equal(before.split(edit.old_text).length, 2, 'fixture 必须唯一命中旧文本');
        prepared.push({ path: edit.path, content: before.replace(edit.old_text, edit.new_text) });
      }
      for (const item of prepared) await writeFile(pathFor(item.path), item.content);
      return { id: 'fixture-batch', label: args.request.label, status: 'committed', changed: prepared.map(item => item.path), reverted: [], conflicts: [] };
    }
    case 'exec_command': {
      assert.equal(args.cmd, process.execPath, 'fixture 只允许运行当前 Node');
      assert.ok(['sort.test.mjs', 'deletion.test.mjs', 'delivery-command.mjs', 'generate-command.mjs'].includes(args.args?.[0]));
      assert.equal(args.args.length, 1);
      if (failVerificationOnce) {
        failVerificationOnce = false;
        return { success: false, stdout: '', stderr: 'fixture transient verification failure', exit_code: 1,
          workspace_changes: { complete: true, total: 0, paths: [], code_version: await currentVersion() } };
      }
      const tracked = args.args[0] === 'generate-command.mjs' ? ['command-sort.mjs', 'command-old.mjs'] : [];
      const before = await snapshot(tracked);
      const result = await new Promise<{ success: boolean; stdout: string; stderr: string; exit_code: number | null }>(resolveResult => {
        const child = spawn(process.execPath, args.args, { cwd: workspace,
          env: { ...process.env, DELIVERY_TEST_FAILURE: failOrdinary ? 'yes' : 'no' } });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', error => resolveResult({ success: false, stdout, stderr: String(error), exit_code: null }));
        child.on('close', code => resolveResult({ success: code === 0, stdout, stderr, exit_code: code }));
      });
      const after = await snapshot(tracked);
      const paths = after.files.filter((file, index) => file.fingerprint !== before.files[index].fingerprint).map(file => file.path);
      const entries = await Promise.all(paths.map(async path => ({ path,
        kind: await lstat(pathFor(path)).then(metadata => metadata.isFile() ? 'file' : 'other', error => {
          if (error.code === 'ENOENT') return 'removed';
          throw error;
        }),
      })));
      return { ...result, workspace_changes: { complete: true, total: paths.length, paths, entries,
        ...(!paths.length ? { code_version: await currentVersion() } : {}) } };
    }
    default: throw new Error(`unexpected fixture invoke: ${command}`);
  }
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { saveModelRoutingConfig } = await import('../api/providerConfig');
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['deepseek'], modelOrder: {} });
const { runAgent } = await import('../api/agent');
const { selectContinuation, createContinuationTracker } = await import('../api/continuationState');
const { executeHeadless } = await import('../api/headless');
const { restrictSubAgentOptions } = await import('../api/subAgentDispatch');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
const hookEvents: string[] = [];
const settings = getAgentSettings();
saveAgentSettings({ ...settings, hooksEnabled: true, hooks: ['task_complete', 'task_error'].map(event => ({
  id: event, name: event, event, kind: 'prompt', promptText: '记录任务状态', enabled: true,
  command: '', httpMethod: 'POST', httpHeaders: '', mcpServerId: '', mcpToolName: '', mcpArguments: '', agentProfileId: '', timeoutSeconds: 2, failurePolicy: 'continue',
})) as typeof settings.hooks });

type Reply = string | { name: string; arguments: object };
async function run(request: string, replies: (Reply | (() => Reply))[], extra: Partial<AgentOptions> = {}) {
  let requests = 0;
  const bodies: any[] = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const queued = replies[requests++];
    assert.notEqual(queued, undefined, '交付检查不得额外调用模型');
    const reply = typeof queued === 'function' ? queued() : queued;
    const delta = typeof reply === 'string' ? { content: reply } : { tool_calls: [{ index: 0, id: `call-${requests}`, function: { name: reply.name, arguments: JSON.stringify(reply.arguments) } }] };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  hookEvents.length = 0;
  const result = await runAgent(request, { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', workspacePath: workspace, apiKey: 'fixture-key', maxIterations: 3, autoVerifyAfterEdits: false, onHook: hook => hookEvents.push(hook.event), ...extra });
  assert.equal(requests, replies.length, request);
  for (const body of bodies) {
    const calls = body.messages.flatMap((message: any) => (message.tool_calls ?? []).map((call: any) => call.id));
    const answers = body.messages.filter((message: any) => message.role === 'tool').map((message: any) => message.tool_call_id);
    assert.deepEqual([...calls].sort(), [...answers].sort(), '标准工具协议消息必须成对');
  }
  return result;
}
const write = (content: string): Reply => ({ name: 'write_file', arguments: { path: 'sort.mjs', content } });
const verify: Reply = { name: 'exec_command', arguments: { cmd: process.execPath, args: ['sort.test.mjs'], verification: true } };
const correctSort = 'export const sort = values => [...values].sort((a, b) => a - b);';
const project = (result: AgentRunResult) => projectTaskCompletion(result, result.toolCalls, result.verification);
function assertSameChecks(actual: AgentRunResult['verification'], expected: AgentRunResult['verification']) {
  assert.ok(actual?.evidenceScope && expected?.evidenceScope);
  // 每次收尾都会重新记录覆盖范围与时间，检查本身、版本和退出码必须保留。
  assert.deepEqual(actual.evidenceScope.paths, ['.']);
  const refreshed = structuredClone(expected);
  refreshed.evidenceScope!.paths = ['.'];
  for (const [index, row] of [refreshed, ...refreshed.checks || []].entries()) {
    if (!row.evidenceScope) continue;
    const scope = (index === 0 ? actual : actual.checks?.[index - 1])?.evidenceScope;
    assert.ok(scope && Date.parse(scope.recordedAt) >= Date.parse(row.evidenceScope.recordedAt));
    row.evidenceScope.recordedAt = scope.recordedAt;
  }
  assert.deepEqual(actual, refreshed);
}
async function verifiedSort(sessionId: string) {
  await writeFile(pathFor('sort.mjs'), 'export const sort = values => values;');
  const result = await run('创建排序模块并检查', [write(correctSort), verify, '排序已检查。'], { sessionId });
  assert.equal(result.verification?.status, 'passed');
  return { sessionId, continuationState: result.continuationState };
}
try {
  for (const fails of [false, true]) {
    await rm(join(workspace, 'command-sort.mjs'), { force: true });
    await writeFile(join(workspace, 'command-old.mjs'), 'old module');
    await writeFile(join(workspace, 'generate-command.mjs'), `import { writeFileSync, unlinkSync } from 'node:fs';\nwriteFileSync('command-sort.mjs', ${JSON.stringify(correctSort)});\nunlinkSync('command-old.mjs');\nprocess.exit(${fails ? 1 : 0});`);
    const commandStore = createActivityStore();
    const commandRun = commandStore.begin('delivery:command', workspace);
    const beforeCommand = nativeCalls.length;
    const commandResult = await run('创建并保存排序模块', [{ name: 'exec_command', arguments: { cmd: process.execPath, args: ['generate-command.mjs'] } }, '命令已结束，尚未做项目检查。', ...(fails ? ['未能恢复命令，仍未完成。', '未能恢复命令，仍未完成。'] : [])], {
      sessionId: 'command-artifact-session', maxIterations: 2, onToolStart: tool => commandRun.toolStarted(tool), onToolCall: (tool, result) => commandRun.toolFinished(tool, result),
    });
    const commandArtifacts = collectTaskArtifacts({ activity: commandStore.get('delivery:command'), delivery: commandResult.delivery, verification: commandResult.verification });
    const commandFile = primaryOpenArtifact(commandArtifacts)!;
    assert.equal(commandFile?.path, 'command-sort.mjs', '通过命令实际生成的文件进入成果入口');
    assert.ok(commandArtifacts.some(item => item.kind === 'deletion' && item.path === 'command-old.mjs'), '实际删除不作为可打开文件');
    const commandPreview = await loadPreview(commandFile.path!, workspace);
    assert.equal(commandPreview.ok, true);
    assert.equal(commandPreview.content, correctSort, '命令成果预览读取真实临时文件');
    assert.equal(nativeCalls.slice(beforeCommand).filter(command => command === 'exec_command').length, 1);
    assert.equal(nativeCalls.slice(beforeCommand).filter(command => command === 'write_file').length, 0, '没有重复写文件来补成果入口');
    assert.deepEqual(hookEvents, ['task_error'], '尚未检查或命令失败时不触发完成Hook');
    if (fails) {
      assert.equal(commandResult.commandIncomplete, true);
      assert.deepEqual(commandResult.delivery?.changedPaths, [], '失败命令的文件展示不放宽交付门');
      assert.match(commandFile.detail ?? '', /命令未成功结束/);
      assert.equal(commandArtifacts.find(item => item.kind === 'command')?.status, 'failed');
    } else {
      assert.equal(project(commandResult).badge[1], '待验证');
      assert.deepEqual(commandResult.delivery?.changedPaths, ['command-sort.mjs', 'command-old.mjs']);
    }
  }
  await writeFile(join(workspace, 'batch-a.mjs'), 'export const first = 1;');
  await writeFile(join(workspace, 'batch-b.mjs'), 'export const second = 1;');
  const batchStore = createActivityStore();
  const batchRun = batchStore.begin('delivery:batch', workspace);
  const beforeBatch = nativeCalls.length;
  const batchResult = await run('把两个模块里的数值从1改为2', [{ name: 'batch_replace', arguments: { label: '更新两个模块', edits: [
    { path: 'batch-a.mjs', old_text: '= 1', new_text: '= 2' }, { path: 'batch-b.mjs', old_text: '= 1', new_text: '= 2' },
  ] } }, '文件已修改，尚未检查。'], { sessionId: 'batch-session', onToolStart: tool => batchRun.toolStarted(tool), onToolCall: (tool, result) => batchRun.toolFinished(tool, result) });
  assert.deepEqual(batchResult.delivery?.changedPaths, ['batch-a.mjs', 'batch-b.mjs']);
  assert.equal(project(batchResult).badge[1], '待验证', '批量写入不代替独立检查');
  const batchArtifacts = collectTaskArtifacts({ activity: batchStore.get('delivery:batch'), verification: batchResult.verification, delivery: batchResult.delivery });
  assert.deepEqual(batchArtifacts.filter(item => item.kind === 'change').map(item => item.path), ['batch-a.mjs', 'batch-b.mjs']);
  const batchFile = primaryOpenArtifact(batchArtifacts)!;
  assert.equal(batchFile.path, 'batch-a.mjs');
  const batchPreview = await loadPreview(batchFile.path!, workspace);
  assert.equal(batchPreview.ok, true);
  assert.equal(batchPreview.content, 'export const first = 2;', '成果入口读取实际批量修改后的临时文件');
  assert.equal(await readFile(join(workspace, 'batch-b.mjs'), 'utf8'), 'export const second = 2;');
  assert.equal(nativeCalls.slice(beforeBatch).filter(command => command === 'refactor_operation').length, 1, '只执行一次批量操作');
  assert.deepEqual(hookEvents, ['task_error'], '未检查批量成果不能触发完成Hook');
  await writeFile(join(workspace, 'sort.test.mjs'), `import assert from 'node:assert/strict';\nimport { sort } from './sort.mjs';\nfor (const values of [[], [1], [3, 1, 2], [10, 2, -1, 2], [4, 3, 2, 1], [0, -2, 0, 1.5]]) {\n const before = [...values];\n assert.deepEqual(sort(values), [...values].sort((a, b) => a - b));\n assert.deepEqual(values, before, '不应修改输入');\n}\nconsole.log('sorting behavior passed');\n`);
  const textOnly = await run('编写一个基础排序算法并保存到 sort.mjs', ['完成了。```js\n' + correctSort + '\n```'], { sessionId: 'missing-session' });
  assert.equal(project(textOnly).badge[1], '尚未交付');
  assert.deepEqual(hookEvents, ['task_error'], '没有产物不能触发完成 Hook');
  assert.match(textOnly.text, /^尚未交付/);
  assert.equal(await access(join(workspace, 'sort.mjs')).then(() => true, () => false), false);
  const missingSession: Session = {
    id: 'missing-session', title: '合成补交', model: 'fixture', time: '', status: 'err', badge: ['err', '尚未交付'],
    meta: '', chips: [], files: [], workspacePath: workspace, continuationState: JSON.parse(JSON.stringify(textOnly.continuationState)),
    messages: [{ t: 'user', text: '编写一个基础排序算法并保存到 sort.mjs' },
      { t: 'text', runId: 'missing-session:1', taskWorkspacePath: workspace, text: textOnly.text, delivery: textOnly.delivery }],
  };
  const deliveryTurn = await prepareSessionTurn({ text: DELIVERY_CONTINUE_PROMPT },
    { session: missingSession, providerId: 'deepseek', model: 'fixture' }, { persist: () => {} });
  assert.deepEqual(deliveryTurn.continuationState?.delivery, { required: true, changedPaths: [] }, '准备补交保留原交付要求');
  assert.equal(deliveryTurn.continuationState?.taskId, textOnly.continuationState?.taskId);
  const claimedDelivery = await run(DELIVERY_CONTINUE_PROMPT, ['已经把代码保存好了。'],
    { sessionId: missingSession.id, continuationState: deliveryTurn.continuationState });
  assert.equal(project(claimedDelivery).badge[1], '尚未交付', '补交草稿不能让纯正文冒充成果');
  assert.deepEqual(hookEvents, ['task_error']);
  assert.equal(await access(join(workspace, 'sort.mjs')).then(() => true, () => false), false);
  const beforeDelivery = nativeCalls.length;
  const delivered = await run(DELIVERY_CONTINUE_PROMPT, [write(correctSort), verify, '排序文件已保存并通过检查。'],
    { sessionId: missingSession.id, continuationState: claimedDelivery.continuationState });
  assert.equal(project(delivered).status, 'done', JSON.stringify(delivered));
  assert.equal(delivered.verification?.status, 'passed');
  assert.deepEqual(delivered.delivery?.changedPaths, ['sort.mjs']);
  assert.equal(delivered.continuationState?.taskId, textOnly.continuationState?.taskId);
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), correctSort);
  assert.deepEqual(hookEvents, ['task_complete']);
  assert.equal(nativeCalls.slice(beforeDelivery).filter(command => command === 'write_file').length, 1);
  assert.equal(nativeCalls.slice(beforeDelivery).filter(command => command === 'exec_command').length, 1);
  const readOnly = await run('创建排序模块', [{ name: 'read_file', arguments: { path: 'sort.test.mjs' } }, '已完成。']);
  assert.equal(project(readOnly).badge[1], '尚未交付');
  const empty = await run('创建排序模块', [{ name: 'create_dir', arguments: { path: 'empty' } }, '已完成。']);
  assert.equal(project(empty).badge[1], '尚未交付');
  failWrite = true;
  const failedWrite = await run('创建排序模块', [write(correctSort), '已完成。', '仍未完成。', '无法修复编辑。'], { maxIterations: 2 });
  failWrite = false;
  assert.equal(project(failedWrite).status, 'err');
  assert.deepEqual(failedWrite.delivery?.changedPaths, []);
  await writeFile(join(workspace, 'sort.mjs'), 'export const sort = values => values;');
  let writtenActivity: import('../api/agentActivity').RunActivity;
  const written = await run('帮我写段排序代码', [write(correctSort), '已经完成并通过测试。'], { sessionId: 'delivery-session',
    onToolCall: (tool, result) => {
      if (tool.name === 'write_file' && result.success) writtenActivity = {
        runId: 1, workspacePath: workspace, ended: true, phase: 'done', detail: 'fixture', completedTools: 1,
        startedAt: 1, updatedAt: 2, omittedEntries: 0, failedTools: 0, blockedTools: 0,
        entries: [{ id: 1, kind: 'tool', tool: tool.name, file: String(tool.arguments.path), phase: 'coding', label: '写入', status: 'completed', startedAt: 1 }],
      };
    },
  });
  const writtenArtifacts = collectTaskArtifacts({ activity: writtenActivity!, verification: written.verification });
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), correctSort);
  assert.equal(project(written).badge[1], '待验证');
  assert.deepEqual(written.delivery?.changedPaths, ['sort.mjs']);
  assert.equal(written.continuationState?.delivery?.required, true);
  const uncheckedSession: Session = {
    id: 'delivery-session', title: '合成待检查', model: 'fixture', time: '', status: 'err', badge: ['err', '待验证'],
    meta: '', chips: [], files: [], workspacePath: workspace, continuationState: written.continuationState,
    messages: [{ t: 'text', runId: 'delivery-session:1', taskWorkspacePath: workspace, delivery: written.delivery, verification: written.verification, artifacts: writtenArtifacts }],
  };
  const checkTurn = await prepareSessionTurn({ text: VERIFICATION_CHECK_PROMPT },
    { session: uncheckedSession, providerId: 'deepseek', model: 'fixture' }, { persist: () => {} });
  assert.deepEqual(checkTurn.continuationState?.delivery, written.delivery, '准备检查必须保留原文件交付');
  const beforeCheck = nativeCalls.length;
  const claimedCheck = await run(VERIFICATION_CHECK_PROMPT, ['已经确认可用。'], { sessionId: uncheckedSession.id, continuationState: checkTurn.continuationState });
  assert.equal(project(claimedCheck).badge[1], '待验证', '模型正文不能替代首次检查');
  assert.deepEqual(hookEvents, ['task_error']);
  const continued = await run(VERIFICATION_CHECK_PROMPT, [verify, '测试通过。'], { sessionId: uncheckedSession.id, continuationState: claimedCheck.continuationState });
  assert.equal(project(continued).status, 'done', JSON.stringify(continued));
  assert.deepEqual(continued.delivery?.changedPaths, ['sort.mjs']);
  assert.deepEqual(hookEvents, ['task_complete']);
  const requestedRevision = '把排序函数改成降序';
  const revisionTurn = await prepareSessionTurn({ text: requestedRevision, continuation: true },
    { session: { ...uncheckedSession, continuationState: continued.continuationState }, providerId: 'deepseek', model: 'fixture' },
    { persist: () => {} });
  const claimedRevision = await run(requestedRevision, ['已经改成降序，检查也通过了。'],
    { sessionId: uncheckedSession.id, continuationState: revisionTurn.continuationState });
  assert.equal(project(claimedRevision).badge[1], '尚未交付', '新修改要求不能仅凭上轮文件与通过检查被标记完成');
  assert.deepEqual(claimedRevision.delivery?.changedPaths, ['sort.mjs'], '原文件保留用于查看');
  assert.deepEqual(claimedRevision.delivery?.revision, { changedPaths: [] });
  assert.equal(claimedRevision.continuationState?.taskId, continued.continuationState?.taskId);
  assert.deepEqual(hookEvents, ['task_error'], '零工具修改不能触发完成Hook');
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), correctSort, '模型正文没有改变磁盘上的升序函数');
  assert.match(deliverySummary(claimedRevision.delivery, claimedRevision.verification), /本次修改尚未交付/);
  assert.match(project(claimedRevision).meta, /原文件验证通过，本次修改尚未交付/);
  assert.equal(nativeCalls.slice(beforeCheck).filter(command => command === 'write_file').length, 0);
  assert.equal(nativeCalls.slice(beforeCheck).filter(command => command === 'exec_command').length, 1, '首次检查仅执行一次原排序测试');
  const continuationContext = { state: checkTurn.continuationState, messages: uncheckedSession.messages, sessionId: uncheckedSession.id, workspacePath: workspace };
  const continuedArtifacts = collectTaskArtifacts({ verification: continued.verification, delivery: continued.delivery, continuation: continuationContext });
  const continuedFile = primaryOpenArtifact(continuedArtifacts);
  assert.equal(continuedFile?.path, 'sort.mjs', '真实只检查续做仍有主要成果文件');
  assert.equal(continuedFile?.detail, '沿用原任务成果 · 本轮未重新写入');
  const previewedSort = await loadPreview(continuedFile!.path!, workspace);
  assert.equal(previewedSort.ok, true);
  assert.equal(previewedSort.content, correctSort, '最新结果从真实临时磁盘读取同一排序文件');
  const failedArtifacts = collectTaskArtifacts({ verification: { status: 'failed', command: 'fixture check' }, delivery: continued.delivery, continuation: continuationContext });
  assert.equal(primaryOpenArtifact(failedArtifacts)?.path, 'sort.mjs');
  assert.equal(failedArtifacts.find(item => item.kind === 'verification')?.status, 'failed', '可查看文件不代表检查通过');
  const revisionArtifacts = collectTaskArtifacts({ verification: claimedRevision.verification, delivery: claimedRevision.delivery, continuation: continuationContext });
  assert.equal(primaryOpenArtifact(revisionArtifacts)?.path, 'sort.mjs', '新要求未交付也能查看原成果');
  const savedRevision = JSON.parse(JSON.stringify(claimedRevision.continuationState));
  const checkedOld = await run(VERIFICATION_CHECK_PROMPT, [verify, '检查通过。'], { sessionId: uncheckedSession.id, continuationState: savedRevision });
  assert.equal(checkedOld.verification?.status, 'passed');
  assert.equal(project(checkedOld).badge[1], '尚未交付', '跨轮再次检查旧文件不能清除新修改交付要求');
  assert.deepEqual(hookEvents, ['task_error']);
  const unchangedRevision = await run(DELIVERY_CONTINUE_PROMPT, [write(correctSort), verify, '已完成降序修改并检查。'], {
    sessionId: uncheckedSession.id, continuationState: checkedOld.continuationState,
  });
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), correctSort);
  assert.equal(unchangedRevision.verification?.status, 'passed');
  assert.equal(project(unchangedRevision).badge[1], '尚未交付', '原样写回并重跑旧检查不能冒充本次修改');
  assert.deepEqual(unchangedRevision.delivery?.revision, { changedPaths: [] });
  assert.deepEqual(unchangedRevision.delivery?.changedPaths, ['sort.mjs'], '原成果仍保留');
  assert.deepEqual(hookEvents, ['task_error']);
  for (const call of [write(correctSort),
    { name: 'replace_text', arguments: { path: 'sort.mjs', old_text: 'a - b', new_text: 'a - b' } },
    { name: 'write_binary_file', arguments: { path: 'sort.mjs', content_base64: Buffer.from(correctSort).toString('base64') } },
  ]) {
    const unchangedStore = createActivityStore();
    const unchangedRun = unchangedStore.begin('delivery:unchanged', workspace);
    const unchanged = await run(DELIVERY_CONTINUE_PROMPT, [call, '文件已处理。'], {
      sessionId: uncheckedSession.id, continuationState: checkedOld.continuationState,
      onToolStart: tool => unchangedRun.toolStarted(tool), onToolCall: (tool, result) => {
        assert.equal(result.success, true);
        if (tool.name === 'discover_project_checks') assert.equal(result.changed, undefined);
        else {
          assert.equal(tool.name, call.name);
          assert.equal(result.changed, false, `${tool.name} 原样内容不是变化`);
        }
        unchangedRun.toolFinished(tool, result);
      },
    });
    assert.equal(unchanged.verification?.status, 'passed', '原样写入不能使原检查失效');
    assert.equal(unchanged.continuationState?.verification?.status, 'passed', '跨轮检查事实保持一致');
    assert.deepEqual(unchanged.delivery?.revision, { changedPaths: [] });
    assert.equal(project(unchanged).badge[1], '尚未交付');
    assert.equal(await readFile(pathFor('sort.mjs'), 'utf8'), correctSort);
    const activity = unchangedStore.get('delivery:unchanged')!;
    assert.match(activity.entries.find(entry => entry.tool === call.name)?.summary ?? '', /内容未变化/);
    assert.deepEqual(collectTaskArtifacts({ activity }).filter(artifact => artifact.kind === 'change'), [], '原样写入不生成新的文件变更卡');
    assert.deepEqual(hookEvents, ['task_error']);
  }
  const descendingSort = correctSort.replace('a - b', 'b - a');
  const revisionWritten = await run(DELIVERY_CONTINUE_PROMPT, [write(descendingSort), '改动已保存。'], {
    sessionId: uncheckedSession.id, continuationState: checkedOld.continuationState,
  });
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), descendingSort);
  assert.equal(project(revisionWritten).badge[1], '待验证');
  assert.equal(revisionWritten.verification?.status, 'not-run', '实际续改后原检查失效');
  assert.deepEqual(revisionWritten.delivery?.revision?.changedPaths, ['sort.mjs']);
  assert.deepEqual(hookEvents, ['task_error']);
  const descendingTest = `import assert from 'node:assert/strict';\nimport { sort } from './sort.mjs';\nassert.deepEqual(sort([3, 1, 2]), [3, 2, 1]);\n`;
  const ascendingTest = await readFile(join(workspace, 'sort.test.mjs'), 'utf8');
  await writeFile(join(workspace, 'sort.test.mjs'), descendingTest);
  await assert.rejects(run(VERIFICATION_CHECK_PROMPT, [], {
    mode: 'autoedit', sessionId: uncheckedSession.id, continuationState: structuredClone(revisionWritten.continuationState),
  }), /RESUME_WORKSPACE_CHANGED/);
  let confirmedChange = false;
  const revisionVerified = await run(VERIFICATION_CHECK_PROMPT, [verify, '降序检查通过。'], {
    mode: 'autoedit', onApprovalRequest: async () => 'approve',
    sessionId: uncheckedSession.id, continuationState: JSON.parse(JSON.stringify(revisionWritten.continuationState)),
    onActionPrompt: async prompt => {
      assert.match(prompt.question, /项目文件发生了变化/);
      confirmedChange = true;
      return 'continue';
    },
  });
  assert.equal(confirmedChange, true);
  assert.equal(project(revisionVerified).status, 'done');
  assert.deepEqual(hookEvents, ['task_complete']);
  assert.equal(revisionVerified.continuationState?.taskId, continued.continuationState?.taskId);
  await writeFile(join(workspace, 'sort.test.mjs'), descendingTest + '\n');
  const automaticVerified = await run(VERIFICATION_CHECK_PROMPT, [verify, '文件变化后检查通过。'], {
    mode: 'fullauto', sessionId: uncheckedSession.id, continuationState: structuredClone(revisionVerified.continuationState),
    onActionPrompt: async () => { throw new Error('完全控制模式不应弹出恢复卡片'); },
  });
  assert.equal(automaticVerified.verification?.status, 'passed');
  assert.equal(project(automaticVerified).status, 'done');
  await writeFile(join(workspace, 'sort.mjs'), 'export const sort = values => values;');
  await writeFile(join(workspace, 'sort.test.mjs'), ascendingTest);
  const deliveredScript = `import { sort } from './sort.mjs';\nconsole.log(JSON.stringify(sort([3, 1, 2])));`;
  const ordinaryCommand: Reply = { name: 'exec_command', arguments: { cmd: process.execPath, args: ['delivery-command.mjs'] } };
  const naturalEdit = '把输出改成更清楚一点';
  for (const [index, prompt] of [VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, naturalEdit].entries()) {
    const sessionId = 'followup-session-' + index;
    await writeFile(pathFor('sort.mjs'), 'export const sort = values => values;');
    await rm(pathFor('delivery-command.mjs'), { force: true });
    failVerificationOnce = true;
    const interruptedCheck = await run('创建排序模块和运行脚本并检查', [write(correctSort),
      { name: 'write_file', arguments: { path: 'delivery-command.mjs', content: deliveredScript } }, verify, '检查失败，需要继续。'],
      { sessionId, maxIterations: 4 });
    assert.equal(interruptedCheck.verification?.status, 'failed');
    assert.deepEqual(interruptedCheck.delivery?.changedPaths, ['sort.mjs', 'delivery-command.mjs']);
    const saved = JSON.parse(JSON.stringify(interruptedCheck.continuationState));
    const recoverySession: Session = {
      id: sessionId, title: '合成续做', model: 'fixture', time: '', status: 'err', badge: ['err', '验证失败'],
      meta: '', chips: [], files: [], workspacePath: workspace, continuationState: saved,
      messages: [{ t: 'user', text: '创建排序模块并检查' }, { t: 'text', text: interruptedCheck.text,
        runId: 'followup-session:1', taskWorkspacePath: workspace, delivery: interruptedCheck.delivery, verification: interruptedCheck.verification }],
    };
    const persisted: Partial<Session>[] = [];
    const prepared = await prepareSessionTurn({ text: prompt, continuation: prompt === naturalEdit },
      { session: recoverySession, providerId: 'deepseek', model: 'fixture' },
      { persist: patch => { persisted.push(patch); }, compact: async () => assert.fail('短会话不应触发模型整理') });
    assert.deepEqual(prepared.continuationState?.delivery, saved.delivery, '准备续做草稿必须保留交付证据');
    assert.deepEqual(prepared.continuationState?.verification, saved.verification, '失败检查在发送草稿后仍保留');
    assert.equal(prepared.continuationState?.taskId, interruptedCheck.continuationState?.taskId, '发送续做草稿沿用原任务');
    const checkpoints = persisted.filter(patch => 'continuationState' in patch);
    assert.ok(checkpoints.length > 0, '回合入口必须持久化续做证据');
    for (const patch of checkpoints) assert.deepEqual(patch.continuationState, saved, '不得在其他元数据更新时清空续做证据');
    const beforeContent = await readFile(join(workspace, 'sort.mjs'), 'utf8');
    const beforeCalls = nativeCalls.length;
    const noCheck = await run(prompt, ['文件已经可用。'], { sessionId: recoverySession.id, continuationState: prepared.continuationState });
    assert.equal(project(noCheck).badge[1], '执行结束 · 存在警告', '没有重跑原检查不能仅凭正文清除失败');
    assertSameChecks(noCheck.verification, interruptedCheck.verification);
    assert.deepEqual(noCheck.delivery, prompt === naturalEdit
      ? { ...interruptedCheck.delivery, revision: { changedPaths: [] } } : interruptedCheck.delivery);
    assert.equal(noCheck.continuationState?.taskId, interruptedCheck.continuationState?.taskId);
    assert.deepEqual(hookEvents, ['task_error']);
    let recoveryState = noCheck.continuationState;
    if (prompt === SCRIPT_CONTINUE_PROMPT) {
      const beforeScript = nativeCalls.length;
      const executed = await run(prompt, [ordinaryCommand, '已运行交付的脚本，原排序检查仍需处理。'], {
        sessionId: recoverySession.id, continuationState: recoveryState,
        onToolCall: (tool, result) => {
          if (tool.name === 'exec_command') {
            assert.equal(result.success, true);
            assert.match(String(JSON.stringify(result.result)), /\[1,2,3\]/, '脚本实际输出排序结果');
          }
        },
      });
      assert.equal(nativeCalls.slice(beforeScript).filter(command => command === 'exec_command').length, 1, '已交付脚本只运行一次');
      assert.deepEqual(executed.delivery, interruptedCheck.delivery);
      assertSameChecks(executed.verification, interruptedCheck.verification);
      assert.equal(executed.continuationState?.taskId, interruptedCheck.continuationState?.taskId);
      assert.equal(project(executed).badge[1], '执行结束 · 存在警告');
      assert.deepEqual(hookEvents, ['task_error']);
      recoveryState = executed.continuationState;
    }
    const recovered = await run(prompt, [verify, '原排序检查已通过。'], { sessionId: recoverySession.id, continuationState: recoveryState });
    assert.equal(recovered.verification?.status, 'passed');
    if (prompt === naturalEdit) {
      assert.equal(project(recovered).badge[1], '尚未交付', '恢复原失败检查仍不能替代新增修改');
      assert.deepEqual(hookEvents, ['task_error']);
      assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), beforeContent);
      const revised = await run(DELIVERY_CONTINUE_PROMPT, [write(correctSort + '\n'), verify, '新增修改已保存并检查。'], {
        sessionId: recoverySession.id, continuationState: recovered.continuationState,
      });
      assert.equal(project(revised).status, 'done');
      assert.deepEqual(hookEvents, ['task_complete']);
      await writeFile(join(workspace, 'sort.mjs'), beforeContent);
      continue;
    }
    assert.deepEqual(recovered.delivery, interruptedCheck.delivery);
    assert.equal(recovered.continuationState?.taskId, interruptedCheck.continuationState?.taskId);
    assert.equal(project(recovered).status, 'done', '不重复改文件，仅原检查通过即可完成原交付');
    assert.deepEqual(hookEvents, ['task_complete']);
    assert.equal(nativeCalls.slice(beforeCalls).filter(command => command === 'write_file').length, 0, '续做不得依赖重复写文件制造交付证据');
    assert.equal(nativeCalls.slice(beforeCalls).filter(command => command === 'exec_command').length, prompt === SCRIPT_CONTINUE_PROMPT ? 2 : 1, '原检查只运行一次，脚本续做另运行一次已交付脚本');
    assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), beforeContent);
    assert.equal(await readFile(join(workspace, 'delivery-command.mjs'), 'utf8'), deliveredScript, '运行和检查均不重写已交付脚本');
  }
  for (const [index, prompt] of [TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT].entries()) {
    await writeFile(pathFor('delivery-command.mjs'), 'if (process.env.DELIVERY_TEST_FAILURE === "yes") process.exit(1);');
    const seed = await verifiedSort('ordinary-' + index);
    failOrdinary = true;
    const commandInterrupted = await run('继续运行项目命令', [ordinaryCommand, '已经完成。', '命令仍失败。', '无法修复命令。'],
      { ...seed, maxIterations: 1 });
    assert.equal(commandInterrupted.commandIncomplete, true);
    assert.equal(commandInterrupted.verification?.status, 'passed', '其他检查通过与普通命令失败独立保留');
    assert.equal(project(commandInterrupted).status, 'done');
    assert.equal(project(commandInterrupted).badge[0], 'warning');
    assert.deepEqual(commandInterrupted.delivery?.changedPaths, ['sort.mjs']);
    assert.equal(taskInterruption(commandInterrupted), undefined, '文件已交付且检查通过，普通命令异常不再把任务标未完成');
    const commandSession: Session = { ...uncheckedSession, id: seed.sessionId, continuationState: JSON.parse(JSON.stringify(commandInterrupted.continuationState)),
      messages: [{ t: 'text', runId: 'delivery-session:command', taskWorkspacePath: workspace,
        delivery: commandInterrupted.delivery, verification: commandInterrupted.verification, taskInterruption: taskInterruption(commandInterrupted) }],
    };
    const commandTurn = await prepareSessionTurn({ text: prompt },
      { session: commandSession, providerId: 'deepseek', model: 'fixture' }, { persist: () => {} });
    assert.deepEqual(commandTurn.continuationState?.commands, commandInterrupted.continuationState?.commands);
    assert.deepEqual(commandTurn.continuationState?.delivery, commandInterrupted.delivery);
    assert.deepEqual(commandTurn.continuationState?.verification, commandInterrupted.verification);
    assert.equal(commandTurn.continuationState?.taskId, commandInterrupted.continuationState?.taskId);
    const beforeRecovery = nativeCalls.length;
    const commandClaimed = await run(prompt, ['命令问题已经解决。'],
      { sessionId: commandSession.id, continuationState: commandTurn.continuationState });
    assert.equal(commandClaimed.commandIncomplete, true, '续做不能只凭正文解除原命令失败');
    assert.deepEqual(commandClaimed.continuationState?.commands, commandInterrupted.continuationState?.commands);
    assert.deepEqual(commandClaimed.delivery, commandInterrupted.delivery);
    assertSameChecks(commandClaimed.verification, commandInterrupted.verification);
    assert.equal(commandClaimed.continuationState?.taskId, commandInterrupted.continuationState?.taskId);
    assert.equal(project(commandClaimed).status, 'done');
    assert.equal(project(commandClaimed).badge[0], 'warning');
    assert.deepEqual(hookEvents, ['task_complete']);
    failOrdinary = false;
    const commandRecovered = await run(prompt, [ordinaryCommand, '原命令已成功运行。'],
      { sessionId: commandSession.id, continuationState: commandClaimed.continuationState });
    assert.equal(commandRecovered.commandIncomplete, undefined);
    assert.equal(taskInterruption(commandRecovered), undefined);
    assert.equal(project(commandRecovered).status, 'done', JSON.stringify(commandRecovered));
    assert.deepEqual(commandRecovered.delivery, commandInterrupted.delivery);
    assertSameChecks(commandRecovered.verification, commandInterrupted.verification);
    assert.equal(commandRecovered.continuationState?.taskId, commandInterrupted.continuationState?.taskId);
    assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), correctSort);
    assert.deepEqual(hookEvents, ['task_complete']);
    assert.equal(nativeCalls.slice(beforeRecovery).filter(command => command === 'write_file').length, 0);
    assert.equal(nativeCalls.slice(beforeRecovery).filter(command => command === 'exec_command').length, 1, '只重跑一次原失败命令');
  }
  const bad = await run('编写排序算法', [write('export const sort = values => [...values].sort();'), verify, '排序算法已经完成，所有测试通过。']);
  assert.equal(bad.verification?.status, 'failed');
  assert.equal(project(bad).badge[1], '执行结束 · 存在警告');
  assert.notEqual(bad.verification?.exitCode, 0);
  const good = await run('帮我做个排序工具', [write(correctSort), verify, '排序行为测试通过。']);
  assert.equal(good.verification?.status, 'passed');
  assert.equal(project(good).status, 'done');
  assert.deepEqual(hookEvents, ['task_complete']);
  await writeFile(join(workspace, 'deletion.test.mjs'), `import assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\nassert.equal(existsSync('removed-existing.mjs'), false);\nassert.equal(existsSync('temporary.mjs'), false);\nconsole.log('deletion behavior passed');\n`);
  await writeFile(join(workspace, 'removed-existing.mjs'), 'export const old = true;');
  requiredTest = 'deletion.test.mjs';
  const approveDeletion: AgentOptions['onApprovalRequest'] = async request => {
    assert.equal(request.tool.name, 'delete_file');
    assert.ok(['removed-existing.mjs', 'temporary.mjs', 'guarded-existing.mjs', 'guarded-new.mjs'].includes(request.tool.arguments.path));
    return 'approve';
  };
  const deletedExisting = await run('修改并删除旧模块文件', [
    { name: 'write_file', arguments: { path: 'removed-existing.mjs', content: 'export const old = false;' } },
    { name: 'delete_file', arguments: { path: 'removed-existing.mjs' } },
    { name: 'exec_command', arguments: { cmd: process.execPath, args: ['deletion.test.mjs'], verification: true } },
    '旧模块已删除并检查。',
  ], { maxIterations: 4, onApprovalRequest: approveDeletion });
  assert.deepEqual(deletedExisting.delivery?.changedPaths, ['removed-existing.mjs']);
  assert.equal(project(deletedExisting).status, 'done', '已有文件改后删除并真实验证通过可交付');
  const temporary = await run('新建临时模块', [
    { name: 'write_file', arguments: { path: 'temporary.mjs', content: 'export const temporary = true;' } }, '已写入。',
  ], { sessionId: 'temporary-session' });
  assert.deepEqual(temporary.continuationState?.delivery?.createdPaths, ['temporary.mjs']);
  const removedTemporary = await run('继续删除临时模块', [
    { name: 'delete_file', arguments: { path: 'temporary.mjs' } },
    { name: 'exec_command', arguments: { cmd: process.execPath, args: ['deletion.test.mjs'], verification: true } }, '已检查。',
  ], { sessionId: 'temporary-session', continuationState: temporary.continuationState, onApprovalRequest: approveDeletion });
  assert.deepEqual(removedTemporary.delivery?.changedPaths, []);
  assert.equal(project(removedTemporary).badge[1], '尚未交付', '本轮任务新建后删除不因检查通过而误报交付');
  requiredTest = 'sort.test.mjs';
  for (const existedBefore of [true, false]) {
    const path = existedBefore ? 'guarded-existing.mjs' : 'guarded-new.mjs';
    if (existedBefore) await writeFile(pathFor(path), 'export const original = true;');
    let plan: PlanBlock;
    const progress = (status: string): Reply => ({ name: 'update_plan_step', arguments: {
      runId: plan.runId, planId: plan.planId, attemptId: plan.attemptId, stepId: plan.steps[0].id, status, evidence: '目标文件已删除',
    } });
    const beforeCalls = nativeCalls.length;
    const guarded = await run('修改并删除模块文件', [
      '```plan\n' + JSON.stringify({ summary: '删除模块', steps: [{ text: '修改后删除模块', acceptance: '目标文件不存在', paths: [path], checks: [{ kind: 'file_absent', path }], dependsOn: [] }] }) + '\n```',
      () => progress('doing'),
      { name: 'write_file', arguments: { path, content: 'export const updated = true;' } },
      { name: 'delete_file', arguments: { path } },
      () => progress('done'),
      '文件处理完毕。',
    ], { mode: 'plan', maxIterations: 6,
      onPlanReady: async draft => { plan = draft.record!; return { kind: 'approve' }; },
      onPlanUpdate: current => { plan = current; }, onApprovalRequest: request =>
        request.tool.name === 'delete_file' ? approveDeletion(request) : Promise.resolve('approve' as const),
      onToolCall: (call, result) => {
        if (call.name === 'write_file') assert.deepEqual(result.fileChange, { path, existedBefore });
      },
    });
    assert.equal(nativeCalls.slice(beforeCalls).filter(command => command === 'guarded_task_edit').length, 2);
    assert.equal(await access(pathFor(path)).then(() => true, () => false), false);
    assert.deepEqual(guarded.delivery?.changedPaths, existedBefore ? [path] : [], '受保护计划编辑必须使用编辑前基线');
    assert.equal(guarded.planIncomplete, false);
  }
  let guardedPlan: PlanBlock;
  const guardedSeed = await verifiedSort('guarded-revision');
  const guardedProgress = (status: string): Reply => ({ name: 'update_plan_step', arguments: {
    runId: guardedPlan.runId, planId: guardedPlan.planId, attemptId: guardedPlan.attemptId, stepId: guardedPlan.steps[0].id,
    status, evidence: '先核对当前排序实现',
  } });
  const guardedUnchanged = await run('把排序函数改成降序', [
    '```plan\n' + JSON.stringify({ summary: '修改排序实现', steps: [{ text: '修改排序实现', acceptance: '排序实现存在',
      paths: ['sort.mjs'], checks: [{ kind: 'file_exists', path: 'sort.mjs' }], dependsOn: [] }] }) + '\n```',
    () => guardedProgress('doing'), write(correctSort), () => guardedProgress('done'), '当前文件已处理。',
  ], { mode: 'plan', maxIterations: 5, ...guardedSeed,
    onPlanReady: async draft => { guardedPlan = draft.record!; return { kind: 'approve' }; },
    onPlanUpdate: current => { guardedPlan = current; }, onApprovalRequest: async () => 'approve-all',
    onToolCall: (call, result) => { if (call.name === 'write_file') assert.equal(result.changed, false); },
  });
  assert.equal(guardedUnchanged.verification?.status, 'passed', '受保护原样写回也保留旧通过');
  assert.equal(guardedUnchanged.continuationState?.verification?.status, 'passed');
  assert.deepEqual(guardedUnchanged.delivery?.revision, { changedPaths: [] });
  assert.equal(await readFile(pathFor('sort.mjs'), 'utf8'), correctSort);
  unconfirmedWrite = true;
  const unconfirmed = await run('把排序函数改成降序', [write(correctSort), '已处理。'], {
    ...guardedSeed,
    onToolCall: (_call, result) => assert.equal(result.changed, undefined),
  });
  unconfirmedWrite = false;
  assert.deepEqual(unconfirmed.delivery?.revision, { changedPaths: [] }, '无法观察不能冒充交付');
  assert.equal(unconfirmed.verification?.status, 'not-run', '未知变化仍保守要求复查，不伪装原样');
  assert.equal(project(unconfirmed).badge[1], '尚未交付');
  const thenEdited = await run('修改排序算法', [verify, write(correctSort + '\n'), '全部测试通过。']);
  assert.equal(project(thenEdited).badge[1], '待验证', '编辑前的通过证据必须失效');
  for (const request of ['解释如何实现排序算法', '只给我一个排序代码示例，不要保存', '检索并读取本项目架构知识，只做总结，不修改文件。']) {
    assert.equal(project(await run(request, ['这里是说明。'])).status, 'done');
  }
  const readOnlyBefore = await readFile(join(workspace, 'sort.mjs'), 'utf8');
  const readOnlySummary = await run('检索并读取本项目架构知识，只做总结，不修改文件。', [
    { name: 'read_file', arguments: { path: 'sort.mjs' } }, '已读取当前文件，仅提供总结。',
  ]);
  assert.equal(project(readOnlySummary).status, 'done');
  assert.deepEqual(readOnlySummary.delivery, { required: false, changedPaths: [] });
  assert.deepEqual(hookEvents, ['task_complete']);
  assert.equal(await readFile(join(workspace, 'sort.mjs'), 'utf8'), readOnlyBefore);
  const readOnlyHeadless = await executeHeadless({ prompt: '检索并读取本项目架构知识，只做总结，不修改文件。', workspace, outputFormat: 'json' }, {
    checkpoint: false, resolveModel: () => ({ providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'fixture-key' }), run: async () => readOnlySummary,
  });
  assert.equal(readOnlyHeadless.exitCode, 0);
  assert.equal(readOnlyHeadless.success, true);
  await writeFile(pathFor('sort.mjs'), correctSort);
  const readOnlyRevision = await run('检索并读取本项目架构知识，只做总结，不修改文件。', ['只提供总结。'], {
    sessionId: guardedSeed.sessionId, continuationState: guardedUnchanged.continuationState,
  });
  assert.equal(readOnlyRevision.delivery?.required, false);
  assert.equal(readOnlyRevision.delivery?.revision, undefined);
  assert.deepEqual(readOnlyRevision.delivery?.changedPaths, guardedUnchanged.delivery?.changedPaths, '只读纠偏保留原成果，不伪造新增变更');
  assert.equal(project(await run('附件里有“创建文件”', ['说明。'], { workspaceDeliveryRequest: '解释这个附件' })).status, 'done');
  assert.equal(project(await run('编写排序算法', ['说明。'], { readOnlySubAgent: true })).status, 'done');
  let drain = 0;
  const steered = await run('解释排序算法', ['说明。', '已经创建好了。'], { consumeSteeringMessages: () => ++drain === 2 ? ['现在帮我做个排序工具'] : [] });
  assert.equal(project(steered).badge[1], '尚未交付');
  drain = 0;
  const responseOnly = await run('创建排序模块', ['说明。', '只回复代码。'], { consumeSteeringMessages: () => ++drain === 2 ? ['改为只给我代码，不要保存'] : [] });
  assert.equal(project(responseOnly).status, 'done');
  drain = 0;
  const steeringStates: import('../api/continuationState').ContinuationState[] = [];
  const revisionSteered = await run('继续检查项目成果', ['检查说明。', '降序修改已经完成。'], {
    ...await verifiedSort('steering-revision'),
    consumeSteeringMessages: () => ++drain === 2 ? ['把排序函数改成降序'] : [],
    onContinuationState: state => steeringStates.push(state),
  });
  assert.equal(project(revisionSteered).badge[1], '尚未交付', '执行中新增修改也不能借用原成果');
  assert.deepEqual(revisionSteered.delivery?.revision, { changedPaths: [] });
  assert.ok(steeringStates.some(state => state.delivery?.revision?.changedPaths.length === 0), '纠偏后的未交付要求立即保存');
  assert.deepEqual(hookEvents, ['task_error']);
  const abortRevision = new AbortController();
  const interruptedStates: import('../api/continuationState').ContinuationState[] = [];
  const interruptedSeed = await verifiedSort('interrupted-revision');
  await assert.rejects(run('把排序函数改成降序', ['尚未修改。'], {
    ...interruptedSeed, signal: abortRevision.signal,
    onContinuationState: state => { interruptedStates.push(state); abortRevision.abort(); },
  }));
  assert.deepEqual(interruptedStates[0]?.delivery?.revision, { changedPaths: [] }, '首次模型请求前中断也保留新增修改交付要求');
  const resumedRevision = await run('继续', ['已经完成。'], {
    sessionId: interruptedSeed.sessionId, continuationState: JSON.parse(JSON.stringify(interruptedStates[0])),
  });
  assert.equal(project(resumedRevision).badge[1], '尚未交付');
  const requestsBeforeReject = nativeCalls.length;
  const rejected = await run('创建排序模块', [verify], { mode: 'autoedit', onApprovalRequest: async () => 'reject' });
  assert.equal(rejected.rejectedCalls, 1);
  assert.equal(project(rejected).status, 'pending');
  assert.equal(nativeCalls.slice(requestsBeforeReject).includes('exec_command'), false);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(runAgent('创建排序模块', { providerId: 'deepseek', model: 'DeepSeek V3.2', signal: cancelled.signal }));
  const pending = createContinuationTracker('delivery-interrupted', workspace, undefined, true);
  pending.observe({ name: 'write_file', arguments: { path: 'sort.mjs' } }, { success: true, changed: true }, false, true);
  assert.deepEqual(pending.snapshot().delivery, { required: true, changedPaths: ['sort.mjs'] });
  const legacy = selectContinuation({ id: 'legacy', workspacePath: workspace, messages: [{ t: 'text', delivery: required }] } as any, '继续');
  assert.equal(legacy?.delivery?.required, true);
  const subReadOnly = restrictSubAgentOptions({ providerId: 'deepseek', model: 'DeepSeek V3.2', requireWorkspaceDelivery: true, workspaceDeliveryRequest: '创建排序模块' });
  assert.equal(subReadOnly.requireWorkspaceDelivery, false);
  assert.equal(subReadOnly.workspaceDeliveryRequest, undefined);
  const headless = await executeHeadless({ prompt: '创建排序模块', workspace, outputFormat: 'json', allowWrite: true }, { checkpoint: false, resolveModel: () => ({ providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'fixture-key' }), run: async () => textOnly });
  assert.equal(headless.exitCode, 1);
  assert.equal(headless.success, false);
  assert.deepEqual(headless.payload.delivery, textOnly.delivery);
  console.log('PASS 交付门：正文/只读/空目录/失败写入不算交付，写入待验证，真实磁盘排序检查与跨轮续做、纠偏、拒绝、取消、CLI 状态通过；无额外模型请求');
} finally {
  saveAgentSettings(settings);
  await rm(workspace, { recursive: true, force: true });
}
