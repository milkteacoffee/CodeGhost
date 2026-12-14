import assert from 'node:assert/strict';
import test from 'node:test';
import { BATCH_FILE_READ_TOOL, BATCH_READ_CONCURRENCY, MAX_BATCH_READ_FILES, parseBatchReadFiles, readFilesTool } from '../api/batchFileRead';
import { callShape, evaluatePolicy, parsePermissionPolicy } from '../api/permissionPolicy';
import { retryToolAllowed } from '../api/taskSafety';
import { isReadOnlyTool } from '../api/tools';
import { HEADLESS_READ_ONLY_TOOLS } from '../api/headless';
import { SUB_AGENT_READ_TOOLS, subAgentToolset } from '../api/subAgentTools';
import { createActivityStore, toolActivity } from '../api/agentActivity';
import { toolCategory } from '../lib/toolBatches';
import type { PlanStep } from '../data/types';

const workspacePath = 'D:/independent-batch-fixture';
const files = Array.from({ length: MAX_BATCH_READ_FILES }, (_, index) => ({ path: `src/module-${index}.ts` }));
const pause = () => new Promise(resolve => setTimeout(resolve, 2));

test('批量读取合同有界且自定义协议可见，参数预检不静默丢文件', () => {
  assert.equal(BATCH_FILE_READ_TOOL.name, 'read_files');
  assert.equal(BATCH_FILE_READ_TOOL.inputSchema.properties.files.maxItems, 8);
  assert.deepEqual(parseBatchReadFiles({ files: [{ path: '中文.ts', start_line: 2, line_count: 3, start_column: 4 }] }), [{ path: '中文.ts', start_line: 2, line_count: 3, start_column: 4 }]);
  for (const args of [{}, { files: [] }, { files: [...files, files[0]] }, { files: 'a.ts' }, { files: [null] }, { files: [[]] },
    { files: ['a.ts'] }, { files: [{ path: '' }] }, { files: [{ path: '  ' }] }, { files: [{ path: 'a'.repeat(513) }] },
    { files: [{ path: 'a\0.ts' }] }, { files: [{ path: 'a', content: 'no' }] }, { files: [files[0]], workspacePath: 'other' },
    ...['start_line', 'line_count', 'start_column'].flatMap(key => [0, -1, NaN, Infinity, 1.5, '2', 100000001].map(value => ({ files: [{ path: 'a', [key]: value }] })))]) {
    assert.throws(() => parseBatchReadFiles(args));
  }
});

test('非法批次和缺失工作区在任何读取前失败', async () => {
  let reads = 0;
  const reader = async () => { reads++; return ''; };
  await assert.rejects(readFilesTool({ files: [{ path: 'a', line_count: 0 }] }, { workspacePath }, reader));
  await assert.rejects(readFilesTool({ files }, {}, reader), /明确的工作区/);
  await assert.rejects(readFilesTool({ files }, { workspacePath: ' ' }, reader));
  assert.equal(reads, 0);
});

test('8文件最多4并发、按请求顺序返回，工作区和参数冻结', async () => {
  let active = 0;
  let maximum = 0;
  const args = { files: structuredClone(files) };
  const context = { workspacePath };
  const seen: string[] = [];
  const run = readFilesTool(args, context, async (path, root) => {
    assert.equal(root, workspacePath);
    seen.push(path);
    active++;
    maximum = Math.max(maximum, active);
    await pause();
    active--;
    return path;
  });
  args.files[4].path = 'switched.ts';
  context.workspacePath = 'D:/switched';
  const result = await run;
  assert.equal(maximum, BATCH_READ_CONCURRENCY);
  assert.equal(result.success, true);
  assert.deepEqual(result.result.files.map(entry => entry.result), files.map(file => file.path));
  assert.deepEqual(seen, files.map(file => file.path));
  assert.equal(result.result.succeeded, 8);
});

test('逐文件错误不丢其他结果，空文件和非Error异常保留真实状态', async () => {
  const result = await readFilesTool({ files: [{ path: 'empty' }, { path: 'dir' }, { path: 'missing' }, { path: 'range', start_line: 4 }] }, { workspacePath }, async path => {
    if (path === 'dir') { throw new Error('READ_FILE_IS_DIRECTORY: 请先list_dir'); }
    if (path === 'missing') { throw 'missing'; }
    return '';
  });
  assert.equal(result.success, false);
  assert.equal(result.result.succeeded, 1);
  assert.equal(result.result.failed, 3);
  assert.equal(result.result.files[0].result, '');
  assert.match(result.result.files[1].error!, /list_dir/);
  assert.equal(result.result.files[2].error, 'missing');
  assert.match(result.result.files[3].error!, /总行数/);
  assert.match(result.error!, /已保留其余1个文件/);
});

test('大文件各自携带next_read，多页和Unicode长行没有遗漏', async () => {
  const source = '前'.repeat(11999) + '𠀀' + '后'.repeat(14000);
  const output: string[] = [];
  let request: Record<string, unknown> = { path: 'long.ts' };
  for (let page = 0; page < 5; page++) {
    const result = await readFilesTool({ files: [request] }, { workspacePath }, async () => source);
    const window = result.result.files[0].result as { rows: Array<{ text: string }>; truncated: boolean; next_read: Record<string, unknown> };
    output.push(...window.rows.map(row => row.text));
    if (!window.truncated) { break; }
    request = window.next_read;
  }
  assert.equal(output.join(''), source);
  assert(output.every(part => !/[\uD800-\uDBFF]$/.test(part)));
  const lines = await readFilesTool({ files: [{ path: 'a', start_line: 2, line_count: 1 }] }, { workspacePath }, async () => 'first\r\nsecond\r\nthird');
  assert.equal((lines.result.files[0].result as any).rows[0].text, 'second');
  assert.deepEqual((lines.result.files[0].result as any).next_read, { path: 'a', start_line: 3, start_column: 1, line_count: 1 });
});

test('取消前零读取；取消后不再排队，不把取消伪装成逐文件失败', async () => {
  const controller = new AbortController();
  controller.abort();
  let reads = 0;
  await assert.rejects(readFilesTool({ files }, { workspacePath, signal: controller.signal }, async () => { reads++; return ''; }), { name: 'AbortError' });
  assert.equal(reads, 0);
  const running = new AbortController();
  const run = readFilesTool({ files }, { workspacePath, signal: running.signal }, async () => { reads++; await pause(); return ''; });
  running.abort();
  await assert.rejects(run, { name: 'AbortError' });
  await pause();
  assert.equal(reads, 4);
});

test('批量权限逐路径检查，继承单文件deny/ask，不可用后续文件绕过', () => {
  const shape = callShape('read_files', { files: [{ path: 'src/a.ts' }, { path: 'private/key.txt' }] });
  const policy = (value: object) => parsePermissionPolicy(JSON.stringify(value));
  assert.equal(evaluatePolicy(policy({ allow: ['read_files'], deny: ['read_file(path:private/**)'] }), shape).decision, 'deny');
  assert.equal(evaluatePolicy(policy({ allow: ['read_files'], ask: ['read_file(path:private/**)'] }), shape).bucket, 'ask');
  assert.equal(evaluatePolicy(policy({ allow: ['read_file(path:src/**)'] }), shape).decision, 'ask');
  assert.equal(evaluatePolicy(policy({ allow: ['read_files(path:**)'] }), shape).decision, 'allow');
  assert.equal(evaluatePolicy(policy({ allow: ['read_file'] }), shape).decision, 'allow');
  assert.equal(evaluatePolicy(policy({ deny: ['read_files'] }), shape).decision, 'deny');
});

test('计划重试的批量读取必须全部属于未完成步骤，CLI/子任务仍只读', () => {
  const step = { s: 'todo', paths: ['src/a.ts', 'src/b.ts'] } as PlanStep;
  const call = { name: 'read_files', arguments: { files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] } };
  assert(retryToolAllowed(call, step));
  assert(!retryToolAllowed(call, { ...step, s: 'done' }));
  assert(!retryToolAllowed(call, undefined));
  assert(!retryToolAllowed({ ...call, arguments: { files: [{ path: 'src/a.ts' }, { path: 'other' }] } }, step));
  assert(!retryToolAllowed({ ...call, arguments: { files: [] } }, step));
  assert(isReadOnlyTool('read_files'));
  assert(HEADLESS_READ_ONLY_TOOLS.includes('read_files'));
  assert(SUB_AGENT_READ_TOOLS.includes('read_files'));
  assert.deepEqual(subAgentToolset(false, ['read_file']), ['read_file']);
});

test('执行记录明确批次部分失败及目录原因，不复制原始错误或正文', () => {
  const store = createActivityStore();
  const run = store.begin('batch-read', workspacePath);
  const call = { name: 'read_files', arguments: { files: [{ path: 'a' }, { path: 'b' }] } };
  run.toolStarted(call);
  run.toolFinished(call, { success: false, result: { requested: 2, succeeded: 1, failed: 1, files: [{ error: 'secret-body' }] } });
  const entry = store.get('batch-read')!.entries.at(-1)!;
  assert.equal(entry.label, '批量读取文件');
  assert.equal(entry.status, 'failed');
  assert.match(entry.summary!, /1\/2.*1 个失败/);
  assert(!JSON.stringify(entry).includes('secret-body'));
  assert.equal(toolCategory(entry), 'read');
  assert.equal(toolActivity(call).phase, 'reading');
  const directory = { name: 'read_file', arguments: { path: 'src/main/plans' } };
  run.toolStarted(directory);
  run.toolFinished(directory, { success: false, error: 'READ_FILE_IS_DIRECTORY: raw-path-secret' });
  assert.match(store.get('batch-read')!.entries.at(-1)!.summary!, /目标是目录/);
});
