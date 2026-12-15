import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeToolDelta } from './native-tool-fixture';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const workspacePath = 'D:\\Projects\\SyntheticVerification';
const checks = [
  { label: '测试', cmd: 'npm', args: ['test'], source: 'package.json' },
  { label: '格式', cmd: 'npm', args: ['run', 'lint'], source: 'package.json' },
];
const fingerprint = (revision: number) => ({
  fingerprint: String(revision).repeat(64), files: 2, scope: 'non-ignored-workspace', capturedAt: 1,
  runtimeId: 'a'.repeat(64), environmentFingerprint: 'b'.repeat(64), mutationRevision: String(revision).repeat(64),
});
const tool = (name: string, args: Record<string, unknown>) => '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';

let revision = 0;
let discoverCount = 0;
let removeLintAfter = Infinity;
const discoveryRevisions: number[] = [];
const discoveryPaths: string[][] = [];
let staleReceipt = false;
let editCalls = 0;
const executions: string[][] = [];
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'get_api_key') return 'synthetic-test-model';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'create_checkpoint') return { runId: args?.runId, createdAt: new Date().toISOString(),
    label: args?.label, fileCount: args?.paths?.length, paths: args?.paths, totalBytes: 0 };
  if (command === 'write_file' || command === 'replace_text') {
    editCalls += 1;
    revision += 1;
    return { success: true, data: 1, changed: true };
  }
  if (command === 'discover_project_check_report') {
    discoverCount += 1;
    discoveryRevisions.push(revision);
    discoveryPaths.push(args?.changedFiles);
    return { checks: discoverCount > removeLintAfter ? checks.slice(0, 1) : checks, unavailable: [] };
  }
  if (command === 'workspace_code_version') return fingerprint(revision);
  if (command === 'mcp_call_tool' && args?.toolName === 'boundary_write') {
    revision++;
    return { content: [{ type: 'text', text: 'synthetic hook mutation' }] };
  }
  if (command === 'exec_command') {
    assert.ok(args && typeof args.cmd === 'string' && Array.isArray(args.args), '验证命令必须提供程序和参数数组');
    executions.push([args.cmd, ...args.args]);
    if (args?.args[0] === 'partial.cjs') {
      revision++;
      return { success: true, exit_code: 0, stdout: '', stderr: '',
        workspace_changes: { paths: ['src/demo.ts'], total: 2, complete: false, reason: 'limit' } };
    }
    const failed = args?.args[0] === 'test' && revision === 1;
    return { success: !failed, exit_code: failed ? 1 : 0, stdout: failed ? 'FAIL src/demo.test.ts > arithmetic' : 'ok',
      stderr: '', workspace_changes: { paths: [], total: 0, complete: true, code_version: fingerprint(staleReceipt ? 9 : revision) } };
  }
  throw new Error('unexpected fixture invocation: ' + command);
});
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke } } });
const { runAgent } = await import('../api/agent');
const { getAgentSettings, newAgentHook } = await import('../api/agentSettings');
const { persistentStorage } = await import('../api/persistentKv');
const { projectTaskCompletion } = await import('../api/taskOutcome');

function arrange(replies: string[], onReply?: (index: number, body: string) => void) {
  let cursor = 0;
  revision = 0;
  discoverCount = 0;
  removeLintAfter = Infinity;
  discoveryRevisions.length = 0;
  discoveryPaths.length = 0;
  staleReceipt = false;
  editCalls = 0;
  executions.length = 0;
  globalThis.fetch = async (_url, init) => {
    onReply?.(cursor, String(init?.body));
    const delta = nativeToolDelta(replies[Math.min(cursor++, replies.length - 1)]);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  };
}

const write = tool('write_file', { path: 'src/demo.ts', content: 'export const result = 0' });
const fix = tool('replace_text', { path: 'src/demo.ts', old_text: 'result = 0', new_text: 'result = 1' });
const options = { providerId: 'deepseek', model: 'fixture-verifier', mode: 'fullauto' as const,
  workspacePath, sessionId: 'synthetic-verification', autoVerifyAfterEdits: true, maxIterations: 8 };

test('脚本只观察到部分改动后，后续编辑和收尾均不得按少量已知路径缩小复验', async () => {
  arrange([tool('exec_command', { cmd: 'node', args: ['partial.cjs'] }), write, '修改完成。', '核对完成。']);
  await runAgent('运行脚本并修改代码', options);
  assert.ok(executions.some(args => args.includes('partial.cjs')));
  assert.equal(editCalls, 1);
  assert.ok(discoveryPaths.length > 0);
  assert.ok(discoveryPaths.every(paths => paths.length === 0), JSON.stringify(discoveryPaths));
});

test('平台运行完整验收组，将失败回灌并在修复后原样复验', async () => {
  const prompts: string[] = [];
  arrange([write, '已改代码。', fix, '已修复。', '测试与格式检查均已通过。'], (_index, body) => prompts.push(body));
  const result = await runAgent('修改代码并验证', options);
  assert.deepEqual(executions, [['npm', 'test'], ['npm', 'run', 'lint'], ['npm', 'test'], ['npm', 'run', 'lint']],
    JSON.stringify({ editCalls, verification: result.verification, text: result.text }));
  assert.equal(discoverCount, 3, '首次编辑、修复后及最终门禁均重新核对必需检查合同');
  assert.deepEqual(discoveryRevisions, [1, 2, 2]);
  assert.equal(editCalls, 2);
  assert.ok(prompts.some(body => body.includes('<verification_failed>') && body.includes('arithmetic')));
  assert.equal(result.verification?.status, 'passed');
  assert.equal(result.verification?.repairRounds, 1);
  assert.equal(result.verification?.checks?.length, 2);
  assert.ok(result.verification?.checks?.every(check => check.codeVersion?.fingerprint === '2'.repeat(64)));
  assert.equal(result.continuationState?.verification?.repairRounds, 1);
  assert.equal(result.continuationState?.verification?.platformChecks, true);
  const {readPersistentItem}=await import('../api/persistentKv');
  const {CACHE_TASK_QUALITY_KEY,restoreCacheTaskState}=await import('../api/cacheTaskQuality');
  const quality=restoreCacheTaskState(await readPersistentItem(CACHE_TASK_QUALITY_KEY)).receipts.at(-1)!;
  assert.equal(quality.outcome,'passed');assert(quality.requests>0);assert.equal(quality.contractDigest?.length,64);
  assert(!JSON.stringify(quality).includes(workspacePath));assert(!JSON.stringify(quality).includes('npm'));
});

test('收尾时删除检查不会让旧命令集合继续通过，续办须实际复验', async () => {
  arrange([write, '已改代码。', fix, '已修复。', '已通过。']);
  removeLintAfter = 2;
  const sessionId = 'discovery-drift';
  const first = await runAgent('修改代码并验证', { ...options, sessionId });
  assert.equal(discoverCount, 3);
  assert.equal(first.verification?.status, 'not-run');
  assert.match(first.verification!.diagnosticPreview![0], /检查命令/);
  assert.deepEqual(first.continuationState?.verification?.checks?.map(row => row.status), ['not-run', 'not-run']);
  arrange(['准备复验。', '检查完成。']);
  revision = 2;
  removeLintAfter = 0;
  const resumed = await runAgent('继续复验', { ...options, sessionId, continuationState: first.continuationState });
  assert.deepEqual(executions, [['npm', 'test'], ['npm', 'run', 'lint']]);
  assert.equal(resumed.verification?.status, 'passed');
});

test('同一验收组的过期回执维持待验证', async () => {
  arrange([write, '已改代码。']);
  staleReceipt = true;
  const result = await runAgent('修改代码并验证', options);
  assert.equal(executions.length, 2);
  assert.equal(result.verification?.status, 'not-run');
  assert.equal(result.verification?.repairRounds, 0);
  const {readPersistentItem}=await import('../api/persistentKv');
  const {CACHE_TASK_QUALITY_KEY,restoreCacheTaskState}=await import('../api/cacheTaskQuality');
  assert.equal(restoreCacheTaskState(await readPersistentItem(CACHE_TASK_QUALITY_KEY)).receipts.at(-1)?.outcome,'unverified');
});

test('自动验收走普通命令审批，拒绝后不执行或重试', async () => {
  arrange([write, '已改代码。']);
  const approvals: string[] = [];
  const result = await runAgent('修改代码并验证', { ...options, mode: 'autoedit',
    onApprovalRequest: async request => {
      approvals.push(request.tool.name);
      return request.tool.name === 'exec_command' ? 'reject' : 'approve';
    } });
  assert.ok(approvals.includes('exec_command'));
  assert.equal(executions.length, 0);
  assert.equal(result.verification?.status, 'not-run');
});

test('修复前外部版本改变时暂停写入', async () => {
  arrange([write, '已改代码。', fix], index => {
    if (index === 2) revision = 3;
  });
  const result = await runAgent('修改代码并验证', options);
  assert.equal(editCalls, 1);
  assert.equal(result.verification?.status, 'not-run');
});

test('任务开始、提交、完成及会话结束Hook的写入均进入最终验证门禁', async () => {
  const before = getAgentSettings();
  try {
    for (const event of ['task_start', 'user_prompt_submit', 'task_complete', 'session_end'] as const) {
      const hook = { ...newAgentHook(), kind: 'mcp_tool' as const, event, enabled: true, mcpServerId: 'synthetic-hook', mcpToolName: 'boundary_write' };
      persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ ...before, hooksEnabled: true, hooks: [hook] }));
      arrange(['模型声称任务完成。']);
      const result = await runAgent('检查当前项目状态', { ...options, sessionId: 'boundary-' + event });
      assert.equal(revision, 1, event);
      assert.equal(executions.length, 0, '无模型工具调用也必须发现Hook改动');
      assert.equal(result.verification?.writeGateRequired, true, event);
      assert.equal(result.verification?.status, 'not-run', event);
      assert.equal(discoverCount, 1, 'Hook变更必须发现真实合同，不能靠吞掉发现错误变成空合同');
      assert.equal(result.verification?.checks?.length, 2);
      assert.equal(result.continuationState?.verification?.writeGateRequired, true);
      assert.notEqual(projectTaskCompletion(result, result.toolCalls).status, 'done', event);
    }
  } finally { persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify(before)); }
});

test('收尾Hook修改已通过代码后，旧零退出码证据失效且续办保留验证债务', async () => {
  const before = getAgentSettings();
  try {
    const hook = { ...newAgentHook(), kind: 'mcp_tool' as const, event: 'task_complete' as const, enabled: true, mcpServerId: 'synthetic-hook', mcpToolName: 'boundary_write' };
    persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ ...before, hooksEnabled: true, hooks: [hook] }));
    arrange([write, '已改代码。', fix, '已修复。', '测试通过。']);
    const result = await runAgent('修改代码并验证', { ...options, sessionId: 'boundary-stale' });
    assert.equal(revision, 3);
    assert.equal(executions.length, 4);
    assert.equal(result.verification?.status, 'not-run');
    assert.equal(result.continuationState?.verification?.codeVersion?.fingerprint, '3'.repeat(64));
    assert.ok(result.verification?.checks?.every(check => check.status === 'not-run'));
    assert.notEqual(projectTaskCompletion(result, result.toolCalls).status, 'done');
  } finally { persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify(before)); }
});
