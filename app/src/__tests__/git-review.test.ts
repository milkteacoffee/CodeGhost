import assert from 'node:assert/strict';
import fs from 'node:fs';
import { activeWorkspacePath, gitIssuePresentation, isMissingGitRepository } from '../api/gitPresentation';
import { createLatestRequestGate } from '../api/latestRequest';

// 用延迟 Promise 实际倒序完成请求，校验成功、失败与 loading 都不能被旧请求覆盖。
const gate = createLatestRequestGate();
assert.equal(activeWorkspacePath({ sessionId: '', workspacePath: 'D:/repo', sessions: { work: [] } }), 'D:/repo');
assert.equal(activeWorkspacePath({ sessionId: 'bound', workspacePath: 'D:/global',
  sessions: { work: [{ id: 'bound', workspacePath: 'D:/session' }] } }), 'D:/session');
assert.equal(activeWorkspacePath({ sessionId: 'unbound', workspacePath: 'D:/global',
  sessions: { work: [{ id: 'unbound' }] } }), '', '已有会话无绑定时不能串用全局工作区');
let visible = '';
let loading = false;
async function request(result: Promise<string>) {
  const isCurrent = gate.begin();
  loading = true;
  try { const value = await result; if (isCurrent()) visible = value; }
  catch { if (isCurrent()) visible = 'error'; }
  finally { if (isCurrent()) loading = false; }
}
let finishOld!: (value: string) => void;
let finishNew!: (value: string) => void;
const old = request(new Promise(resolve => { finishOld = resolve; }));
const newer = request(new Promise(resolve => { finishNew = resolve; }));
finishOld('stale'); await old;
assert.equal(visible, ''); assert.equal(loading, true);
finishNew('fresh'); await newer;
assert.equal(visible, 'fresh'); assert.equal(loading, false);
let rejectOld!: (reason: Error) => void;
const oldFailure = request(new Promise((_resolve, reject) => { rejectOld = reject; }));
await request(Promise.resolve('latest'));
rejectOld(new Error('late')); await oldFailure;
assert.equal(visible, 'latest');
const beforeUnmount = gate.begin(); gate.invalidate(); assert.equal(beforeUnmount(), false);

assert.equal(isMissingGitRepository('Not a git repository in the active workspace'), true);
assert.equal(isMissingGitRepository('Not a git repository in the active workspace: permission denied'), false);
assert.equal(isMissingGitRepository('fatal: bad object HEAD'), false);
assert.equal(gitIssuePresentation('Not a git repository in the active workspace').title, '当前目录未初始化 Git');
for (const message of ['Access denied', '无法打开任务工作区：系统找不到指定的文件。', 'fatal: bad object HEAD', 'Not a git repository in the active workspace: permission denied']) {
  assert.deepEqual(gitIssuePresentation(message), { title: '无法读取 Git 项目文件夹', detail: message });
}

const review = fs.readFileSync(new URL('../components/Review.tsx', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../api/gitReviewDiff.ts', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../components/GitDiffPane.tsx', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../components/ReviewGitFiles.tsx', import.meta.url), 'utf8');
const sidebar = fs.readFileSync(new URL('../components/WorkspaceBranchControl.tsx', import.meta.url), 'utf8');
const rust = fs.readFileSync(new URL('../../src-tauri/src/git_tools.rs', import.meta.url), 'utf8');
const schemas = fs.readFileSync(new URL('../api/toolSchemas.ts', import.meta.url), 'utf8');
const styles = fs.readFileSync(new URL('../design.css', import.meta.url), 'utf8');
for (const [functionName, requestName] of [['refreshStatus', 'statusRequests'], ['refreshCommits', 'commitRequests']]) {
  const start = review.indexOf(`const ${functionName} = useCallback`);
  const end = review.indexOf('}), [repoPath]);', start);
  assert.ok(end > start, '合并刷新回调必须有完整边界');
  const body = review.slice(start, end);
  assert.match(body, /current\.run\(async/);
  assert.ok(body.includes(`const isCurrent = ${requestName}.current.begin()`));
  assert.equal((body.match(/if \(!isCurrent\(\)\) return/g) || []).length, 2, '成功与异常均需忽略旧请求');
  assert.match(body, /finally \{\s*if \(isCurrent\(\)\)/);
}
assert.match(review, /setCommitsError\(error instanceof Error/);

// 结构回归检查：有状态的审查实例必须随会话或路径切换重新挂载。
// 不替代桌面端延迟请求的交互验收。
assert.match(review, /<WorkspaceReview key=\{JSON\.stringify\(\[state\.sessionId, activeWorkspacePath\(state\)\]\)\}/);
assert.match(review, /function WorkspaceReview\(\{ active \}/);

assert.match(review, /gitStageFile/);
assert.match(review, /gitDiscardUnstagedFile/);
assert.match(review, /gitAcceptHunk/);
assert.match(review, /gitRejectHunk/);
assert.match(review, /aria-label="接受变更块"/);
assert.match(review, /aria-label="拒绝变更块"/);
assert.match(review, /window\.confirm/);
assert.match(review, /已接受/);
assert.match(review, /全部接受/);
assert.match(review, /全部拒绝/);
assert.match(review, /files\.map\(file/);
assert.match(review, /const activeFile = files\.find/);
assert.match(review, /staged=\{stagedDiff\}/);
assert.match(review, /messages\.findLast\(message => message\.checkpointRunId/);
assert.doesNotMatch(review, /latestUserIndex/);
assert.match(review, /gitListCommits/);
assert.match(sidebar, /gitListBranches/);
assert.match(sidebar, /gitSwitchBranch/);
assert.match(sidebar, /gitCreateBranch/);
assert.match(sidebar, /gitDeleteBranch/);
assert.match(sidebar, /本地/);
assert.match(sidebar, /远程/);
assert.match(sidebar, /搜索 Git 分支/);
assert.match(sidebar, /branch\.remote/);
assert.match(rust, /refs\/remotes\//);
assert.match(rust, /check-ref-format/);
assert.match(rust, /"branch", "-d", "--"/);
assert.match(styles, /\.branch-trigger span \{[^}]*overflow-wrap: anywhere/);
assert.match(styles, /\.branch-option span:first-child \{[^}]*white-space: normal/);
assert.match(styles, /\.branch-menu \{[^}]*left: 0; right: auto/);
assert.match(styles, /\.chat-head \{[^}]*overflow: hidden/);
assert.match(styles, /\.chat-meta \{[^}]*text-overflow: ellipsis/);
assert.doesNotMatch(rust, /args\(&\["add", "\."\]\)/);
assert.match(rust, /accepts_and_rejects_independent_hunks/);
assert.match(rust, /"log",\s*"--all"/);
assert.doesNotMatch(rust, /--max-count=500/);
assert.match(schemas, /name: 'git_stage_file'/);
assert.match(schemas, /name: 'git_discard_file'/);

assert.match(review, /activeFile\?\.unstaged, diffRevision/);
assert.match(review, /hunk\.index, hunk\.fingerprint, repoPath/);
assert.match(review, /safeHunks\.map\(hunk => hunk\.patch\)/);
assert.match(rust, /Sha256::digest\(selected\.as_bytes\(\)\)/);
assert.match(rust, /expected_fingerprint\.is_empty\(\) \|\| expected_fingerprint != selected\.0\.fingerprint/);
// 实际 TS→IPC 参数断言；原生拒绝过期补丁另有 Rust 测试，不能用此断言代替。
const sent: Array<Record<string, unknown>> = [];
(globalThis as any).window = { __TAURI_INTERNALS__: { invoke: async (_cmd: string, args: Record<string, unknown>) => { sent.push(args); return { success: true, data: 'ok' }; } } };
const { gitAcceptHunk, gitRejectHunk } = await import('../api/git');
await gitAcceptHunk('D:/repo', 'a.ts', 0, 'fingerprint-a', 'D:/repo');
await gitRejectHunk('D:/repo', 'a.ts', 1, 'fingerprint-b', 'D:/repo');
assert.deepEqual(sent.map(item => item.hunkFingerprint), ['fingerprint-a', 'fingerprint-b']);
assert.ok(sent.every(item => !('hunkHeader' in item)));
console.log('git review smoke: passed');
