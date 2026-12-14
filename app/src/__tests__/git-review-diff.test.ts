import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitReviewDiffPreview, loadGitReviewDiff } from '../api/gitReviewDiff';
import type { GitDiffHunk } from '../api/git';

const request = { repoPath: 'D:/isolated', filePath: 'src/main.ts' };
const newline = String.fromCharCode(10);
const hunk: GitDiffHunk = { index: 0, header: '@@ -1 +1 @@', preview: 'changed', fingerprint: 'native-sha',
  patch: ['-before', '+after'].join(newline), additions: 1, deletions: 1 };
const dependencies = { diff: async () => 'native-diff', hunks: async () => [] as GitDiffHunk[], timeoutMs: 100 };

test('以原生可操作块快照展示，缺少指纹的旧响应不能逐块操作', async () => {
  const result = await loadGitReviewDiff(request, { ...dependencies, hunks: async () => [hunk, { ...hunk, fingerprint: undefined }] });
  assert.equal(result.text, hunk.patch); assert.deepEqual(result.hunks, [hunk]); assert.equal(result.warning, '');
});
test('未跟踪文件没有块时展示文件差异，参数必须绑定当前项目', async () => {
  const calls: unknown[] = [];
  const result = await loadGitReviewDiff(request, { ...dependencies, diff: async (...args) => { calls.push(args); return '+new'; } });
  assert.equal(result.text, '+new'); assert.deepEqual(calls, [[request.repoPath, request.filePath, request.repoPath]]);
});
test('暂存差异只读且不请求未暂存变更块', async () => {
  const calls: unknown[] = [];
  const result = await loadGitReviewDiff({ ...request, staged: true }, { ...dependencies,
    stagedDiff: async (...args) => { calls.push(args); return '+index-only'; },
    diff: async () => { throw new Error('不得读取未暂存差异'); },
    hunks: async () => { throw new Error('不得读取可操作块'); },
  });
  assert.deepEqual(result, { text: '+index-only', hunks: [], warning: '' });
  assert.deepEqual(calls, [[request.repoPath, request.filePath, request.repoPath]]);
});
test('暂存原生通道显式设置staged并绑定工作区', async () => {
  const calls: unknown[] = [];
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => {
    calls.push([command, args]); return { success: true, data: '+native-index' };
  } } } });
  const result = await loadGitReviewDiff({ ...request, staged: true }, dependencies);
  assert.equal(result.text, '+native-index');
  assert.deepEqual(calls, [['git_diff', { repoPath: request.repoPath, filePath: request.filePath,
    workspacePath: request.repoPath, staged: true, executionMode: undefined }]]);
});
test('暂存读取失败与超时不退回工作区内容', async () => {
  await assert.rejects(loadGitReviewDiff({ ...request, staged: true }, { ...dependencies,
    stagedDiff: async () => { throw new Error('index unavailable'); } }), /index unavailable/);
  await assert.rejects(loadGitReviewDiff({ ...request, staged: true }, { ...dependencies,
    timeoutMs: 5, stagedDiff: () => new Promise(() => {}) }), /超时/);
});
test('一条读取通道失败显式说明降级，不冒称空差异', async () => {
  const fromBlocks = await loadGitReviewDiff(request, { ...dependencies, diff: async () => { throw new Error('read failed'); }, hunks: async () => [hunk] });
  assert.equal(fromBlocks.text, hunk.patch); assert.match(fromBlocks.warning, /完整差异读取失败/);
  const fromText = await loadGitReviewDiff(request, { ...dependencies, hunks: async () => { throw new Error('blocks failed'); } });
  assert.equal(fromText.text, 'native-diff'); assert.match(fromText.warning, /变更块读取失败/);
});
test('两条通道失败或非Error失败均清晰抛出', async () => {
  for (const reason of [new Error('access denied'), 'native-text-error']) {
    await assert.rejects(loadGitReviewDiff(request, { ...dependencies, diff: async () => { throw reason; } }), /access denied|native-text-error/);
  }
});
test('悬挂读取有界超时，迟到结果不能重复结算', async () => {
  let finish: ((value: string) => void) | undefined;
  await assert.rejects(loadGitReviewDiff(request, { ...dependencies, timeoutMs: 5,
    diff: () => new Promise(resolve => { finish = resolve; }), hunks: () => new Promise(() => {}) }), /超时/);
  finish?.('late-diff');
});
test('预览限制DOM数量且明确披露实际省略行数', () => {
  const small = gitReviewDiffPreview(['one', 'two'].join(newline));
  assert.deepEqual(small, { lines: ['one', 'two'], total: 2, omitted: 0 });
  const large = gitReviewDiffPreview(Array.from({ length: 1501 }, (_, index) => String(index)).join(newline));
  assert.equal(large.lines.length, 1200); assert.equal(large.total, 1501); assert.equal(large.omitted, 301);
});
