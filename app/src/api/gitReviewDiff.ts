import { gitDiff, gitDiffHunks, gitUnstagedDiff } from './git';

const DIFF_TIMEOUT_MS = 15_000;
const DIFF_DISPLAY_LINES = 1_200;
type DiffReader = typeof gitUnstagedDiff;
type HunkReader = typeof gitDiffHunks;

function boundedRead<Value>(read: () => Promise<Value>, timeoutMs: number): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('读取 Git 差异超时，请重试；文件操作仍可使用。')), timeoutMs);
    Promise.resolve().then(read).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function loadGitReviewDiff(request: { repoPath: string; filePath: string; staged?: boolean }, dependencies: {
  diff: DiffReader; hunks: HunkReader; timeoutMs: number; stagedDiff?: DiffReader;
} = { diff: gitUnstagedDiff, hunks: gitDiffHunks, timeoutMs: DIFF_TIMEOUT_MS }) {
  const { repoPath, filePath } = request;
  if (request.staged) {
    const read = dependencies.stagedDiff ?? ((repo: string, file: string, workspace?: string) => gitDiff(repo, file, workspace, true));
    const text = await boundedRead(() => read(repoPath, filePath, repoPath), dependencies.timeoutMs);
    return { text, hunks: [], warning: '' };
  }
  const [diff, blocks] = await Promise.allSettled([
    boundedRead(() => dependencies.diff(repoPath, filePath, repoPath), dependencies.timeoutMs),
    boundedRead(() => dependencies.hunks(repoPath, filePath, repoPath), dependencies.timeoutMs),
  ]);
  const safeHunks = blocks.status === 'fulfilled' ? blocks.value.filter(hunk => hunk.fingerprint && hunk.patch) : [];
  if (diff.status === 'rejected' && !safeHunks.length) {
    throw diff.reason instanceof Error ? diff.reason : new Error(String(diff.reason));
  }
  const warning = diff.status === 'rejected' ? '完整差异读取失败，当前展示可核验的未暂存变更块。'
    : blocks.status === 'rejected' ? '变更块读取失败，可查看差异并按文件操作；请重试后再逐块审查。' : '';
  const text = safeHunks.length ? safeHunks.map(hunk => hunk.patch).join('\n') : diff.status === 'fulfilled' ? diff.value : '';
  return { text, hunks: safeHunks, warning };
}

export function gitReviewDiffPreview(text: string) {
  const lines = text.split('\n');
  return { lines: lines.slice(0, DIFF_DISPLAY_LINES), total: lines.length, omitted: Math.max(0, lines.length - DIFF_DISPLAY_LINES) };
}
