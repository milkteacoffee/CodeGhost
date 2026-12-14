export interface ActiveRunScope {
  key: string;
  workspacePath: string;
}

export type ParallelStartDecision =
  | { allowed: true }
  | { allowed: false; reason: 'duplicate-session' | 'workspace-conflict' | 'limit'; message: string };

export function normalizeWorkspacePath(path: string): string {
  const value = path.trim().replace(/\\/g, '/').toLowerCase()
    .replace(/^\/\/\?\/unc\//, '//').replace(/^\/\/\?\//, '');
  const prefix = value.startsWith('//') ? '//' : value.startsWith('/') ? '/' : '';
  const parts: string[] = [];
  for (const part of value.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (parts.length && !/^[a-z]:$/.test(parts.at(-1)!)) parts.pop(); }
    else parts.push(part);
  }
  return prefix + parts.join('/');
}

/** 按目录边界检查包含关系，不把 repo 与 repo-other 当作同一目录。 */
export function workspacesOverlap(left: string, right: string): boolean {
  const a = normalizeWorkspacePath(left); const b = normalizeWorkspacePath(right);
  if (!a || !b) return true; // 默认/未知工作区不能证明隔离，保守互斥。
  return a === b || a.startsWith(b.endsWith('/') ? b : b + '/') || b.startsWith(a.endsWith('/') ? a : a + '/');
}

/**
 * 不同工作区可并行；同一工作区的写操作必须串行，避免两个 Agent 相互覆盖。
 * 需要并行处理同一仓库时，用户应为任务创建隔离的 Git Worktree。
 */
export function evaluateParallelStart(
  activeRuns: ActiveRunScope[],
  candidate: ActiveRunScope,
  maxParallelRuns = 3,
): ParallelStartDecision {
  if (activeRuns.some(run => run.key === candidate.key)) {
    return { allowed: false, reason: 'duplicate-session', message: '当前会话已有任务正在运行' };
  }
  if (activeRuns.length >= maxParallelRuns) {
    return { allowed: false, reason: 'limit', message: `最多同时运行 ${maxParallelRuns} 个任务，请等待或停止一个任务` };
  }
  if (activeRuns.some(run => workspacesOverlap(run.workspacePath, candidate.workspacePath))) {
    return { allowed: false, reason: 'workspace-conflict', message: '该工作区已有任务运行；请创建隔离 Worktree 后再并行' };
  }
  return { allowed: true };
}
