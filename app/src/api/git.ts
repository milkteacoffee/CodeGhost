// ══════════════════════════════════════════════════
// Git API - 前端调用 Tauri Git 操作命令
// ══════════════════════════════════════════════════

import { invoke } from '@tauri-apps/api/core';
import { invokeNativeOperation } from './nativeOperation';
import type { NativeExecutionMode } from '../data/types';
import { markStopUnconfirmed, parseGitStopFailure, type GitStopFailure } from './executionFailure';
import { describeGitPushFailure, redactGitPushOutput } from './gitPushDiagnostics';

export interface GitFileStatus {
  path: string;
  status: string; // "modified", "added", "deleted", "untracked"
  staged: boolean;
  unstaged: boolean;
}

export interface GitDiffHunk {
  index: number;
  header: string;
  preview: string;
  /** 缺少指纹的旧桥响应只可查看，不可操作。 */
  fingerprint?: string;
  patch?: string;
  additions: number;
  deletions: number;
}

export interface GitStatus {
  branch: string;
  files: GitFileStatus[];
  is_clean: boolean;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  refs: string;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string;
  localName: string;
}

export interface GitResult<T> {
  success: boolean;
  data?: T;
  error?: string;
  /** 仅宿主回传的停止未确认观测；老宿主/Rust可不提供。 */
  stop_failure?: GitStopFailure;
  file_list_summary?: GitFileListSummary;
  commit_list_summary?: GitCommitListSummary;
}

function gitFailure(result: GitResult<unknown>, fallback: string): Error {
  const error = new Error(result.error || fallback);
  const failure = parseGitStopFailure(result.stop_failure);
  return !result.success && failure ? markStopUnconfirmed(error, failure) : error;
}

export interface GitRemoteRequest { repoPath: string; url?: string; workspacePath?: string; timeoutSecs?: number }
let remoteSequence = 0;

/** 下载操作使用独立 commandId，运行中停止与排队停止都交给已有原生注册表。 */
export async function gitRemoteOperation(command: 'git_clone' | 'git_pull', request: GitRemoteRequest,
  signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  signal?.throwIfAborted();
  const commandId = `git-remote-${Date.now()}-${++remoteSequence}`;
  const cancel = () => { void invoke('cancel_command', { commandId }).catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await invoke<GitResult<string>>(command, { request, commandId, executionMode });
    if (!result || typeof result.success !== 'boolean' || (result.success && typeof result.data !== 'string')) {
      throw new Error('Git 下载响应无效，请核对目标目录，不要自动重试。');
    }
    if (!result.success) { throw gitFailure({ ...result, error: redactGitPushOutput(result.error || 'Git 下载失败') }, 'Git 下载失败'); }
    return redactGitPushOutput(result.data || 'Git 操作已完成');
  } catch (failure) {
    if (failure instanceof Error) { failure.message = redactGitPushOutput(failure.message); }
    throw failure;
  } finally { signal?.removeEventListener('abort', cancel); }
}

/**
 * 提交历史省略统计。宿主只做 limit+1 的前瞻读取，因此只能给出「是否至少还有 1 条」的下限，
 * 不提供 total_count，也不推算全量总数。
 */
export interface GitCommitListSummary {
  limit: number;
  returned_count: number;
  has_more: boolean;
  omitted_count_lower_bound: number;
  truncated: boolean;
}

export interface GitCommitListReport {
  summary: GitCommitListSummary;
  scope: string;
  commits: GitCommitInfo[];
}

export interface GitFileListSummary {
  limit: number;
  total_count: number;
  returned_count: number;
  omitted_count: number;
  excluded_count: number;
  truncated: boolean;
}

export interface GitFileListReport {
  files: string[];
  summary: GitFileListSummary;
  scope: string;
}

/**
 * 获取 Git 仓库状态
 */
export async function gitStatus(repoPath: string, workspacePath?: string, executionMode?: NativeExecutionMode): Promise<GitStatus> {
  const result: GitResult<GitStatus> = await invoke('git_status', { repoPath, workspacePath, executionMode });
  if (!result.success || !result.data) {
    throw gitFailure(result, 'Failed to get git status');
  }
  return result.data;
}

/**
 * 列出 Git 索引和未忽略的未跟踪文件（仓库相对路径）。
 * 供 headless 建立检查点使用：比全盘扫描更适合作为「Agent 可能改动的文件」候选集。
 */
export async function gitTrackedFiles(repoPath: string, workspacePath?: string, limit?: number): Promise<string[]> {
  const result: GitResult<string[]> = await invoke('git_list_files', { repoPath, workspacePath, limit });
  if (!result.success || !Array.isArray(result.data) || !result.data.every(path => typeof path === 'string')) {
    throw gitFailure(result, 'Git 文件清单必须是文件路径数组，请使用支持结构化清单的宿主');
  }
  return result.data;
}

export async function gitFileListReport(repoPath: string, workspacePath?: string, limit?: number, executionMode?: NativeExecutionMode): Promise<GitFileListReport> {
  const result: GitResult<string[]> = await invoke('git_list_files', { repoPath, workspacePath, limit, executionMode });
  if (!result.success || !Array.isArray(result.data)) {
    throw gitFailure(result, 'Failed to list git files');
  }
  if (!result.file_list_summary) throw new Error('Git 文件清单缺少省略统计，请使用支持完整清单报告的宿主');
  return {
    summary: result.file_list_summary,
    scope: '当前仓库索引文件及未忽略的未跟踪文件；内部 .codeghost 目录已排除。总数不含被 Git 忽略的未跟踪文件，不代表磁盘全部文件。Git 元数据必须处于当前已授权工作区内；不支持元数据位于该工作区之外的 worktree/子模块布局。',
    files: result.data,
  };
}

/**
 * Git commit
 */
export async function gitCommit(repoPath: string, message: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invokeNativeOperation('git_commit', { repoPath, message, workspacePath, executionMode }, signal);
  if (!result.success || !result.data) {
    throw gitFailure(result, 'Failed to commit');
  }
  return result.data;
}

/**
 * Git push
 */
export async function gitPush(repoPath: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invokeNativeOperation('git_push', { repoPath, workspacePath, executionMode }, signal);
  if (!result.success) {
    throw gitFailure({ ...result, error: describeGitPushFailure(result.error) }, 'Git 推送失败');
  }
  if (typeof result.data !== 'string') throw new Error('Git 推送响应无效，无法确认执行结果');
  return redactGitPushOutput(result.data.trim()) || 'Git 已报告推送成功；未额外复核远端引用。';
}

/**
 * Git init
 */
export async function gitInit(repoPath: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invokeNativeOperation('git_init', { repoPath, workspacePath, executionMode }, signal);
  if (!result.success || !result.data) {
    throw gitFailure(result, 'Failed to init repository');
  }
  return result.data;
}

/**
 * 获取 Git diff
 */
export async function gitDiff(repoPath: string, filePath?: string, workspacePath?: string, staged = false, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invoke('git_diff', { 
    repoPath, 
    filePath: filePath || null,
    workspacePath,
    executionMode,
    staged,
  });
  if (!result.success || typeof result.data !== 'string') {
    throw gitFailure(result, 'Failed to get diff');
  }
  return result.data;
}

export async function gitListCommits(repoPath: string, workspacePath?: string, limit?: number): Promise<GitCommitInfo[]> {
  const result: GitResult<GitCommitInfo[]> = await invoke('git_list_commits', { repoPath, workspacePath, limit });
  if (!result.success) throw gitFailure(result, 'Failed to get git commit history');
  return result.data || [];
}

export async function gitUnstagedDiff(repoPath: string, filePath: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_diff', {
    repoPath, filePath, workspacePath, staged: false, unstagedOnly: true,
  });
  if (!result.success || typeof result.data !== 'string') {
    throw gitFailure(result, '读取未暂存差异失败');
  }
  return result.data;
}

export async function gitCommitListReport(repoPath: string, workspacePath?: string, limit?: number, executionMode?: NativeExecutionMode): Promise<GitCommitListReport> {
  const result: GitResult<GitCommitInfo[]> = await invoke('git_list_commits', { repoPath, workspacePath, limit, executionMode });
  if (!result.success || !Array.isArray(result.data)) {
    throw gitFailure(result, 'Failed to get git commit history');
  }
  if (!result.commit_list_summary) throw new Error('Git 提交历史缺少省略统计，请使用支持完整提交报告的宿主');
  return {
    summary: result.commit_list_summary,
    scope: '本地全部 refs 可达的提交，含已缓存的远程跟踪引用以及有效 HEAD（分离 HEAD 也包含）；不执行 fetch，不代表远端服务器最新历史，也不含不可达的 reflog 条目。has_more 仅表示至少还有 1 条未返回，不推算全量总数；omitted_count_lower_bound 只是省略条数下限（0 或 1）。未启用 replace 对象替换。' + (executionMode === 'fullauto' ? '按当前系统账号权限访问指定仓库。' : 'Git 元数据必须位于当前已授权工作区内。'),
    commits: result.data,
  };
}

export async function gitListBranches(repoPath: string, workspacePath?: string, executionMode?: NativeExecutionMode): Promise<GitBranchInfo[]> {
  const result: GitResult<GitBranchInfo[]> = await invoke('git_list_branches', { repoPath, workspacePath, executionMode });
  if (!result.success || !Array.isArray(result.data)) throw gitFailure(result, 'Failed to get git branches');
  return result.data;
}

export async function gitBranchListReport(repoPath: string, workspacePath?: string, limit = 200, executionMode?: NativeExecutionMode) {
  const branches = await gitListBranches(repoPath, workspacePath, executionMode);
  const returned = branches.slice(0, limit);
  return {
    summary: { limit, total_count: branches.length, returned_count: returned.length,
      omitted_count: branches.length - returned.length, truncated: branches.length > returned.length },
    scope: '仅列当前仓库本地分支和已缓存的远程跟踪引用；不执行 fetch，不代表远端服务器最新分支。符号引用（如 origin/HEAD）不作为分支条目；空仓库尚无分支引用，分离 HEAD 时没有当前本地分支。' + (executionMode === 'fullauto' ? '按当前系统账号权限访问指定仓库。' : 'Git 元数据必须位于已授权工作区内。'),
    branches: returned,
  };
}

export async function gitSwitchBranch(repoPath: string, branch: string, remote: boolean, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_switch_branch', { repoPath, branch, remote, workspacePath });
  if (!result.success) throw gitFailure(result, 'Failed to switch git branch');
  return result.data || '';
}

export async function gitCreateBranch(repoPath: string, branch: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_create_branch', { repoPath, branch, workspacePath });
  if (!result.success) throw gitFailure(result, 'Failed to create git branch');
  return result.data || '';
}

export async function gitDeleteBranch(repoPath: string, branch: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_delete_branch', { repoPath, branch, workspacePath });
  if (!result.success) throw gitFailure(result, 'Failed to delete git branch');
  return result.data || '';
}

export interface GitWorktree {
  path: string;
  branch: string;
}

export async function gitCreateWorktree(repoPath: string, destination: string, branch: string): Promise<GitWorktree> {
  const result: GitResult<GitWorktree> = await invoke('git_create_worktree', { repoPath, destination, branch });
  if (!result.success || !result.data) throw gitFailure(result, '创建 Git Worktree 失败');
  return result.data;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  isCurrent: boolean;
  locked: boolean;
  prunable: boolean;
  exists: boolean;
  clean: boolean;
}

export interface GitWorktreeRemoval {
  path: string;
  branch: string;
  branchDeleted: boolean;
  message: string;
}

export async function gitListWorktrees(repoPath: string): Promise<GitWorktreeInfo[]> {
  const result: GitResult<GitWorktreeInfo[]> = await invoke('git_list_worktrees', { repoPath });
  if (!result.success) throw gitFailure(result, '读取 Git Worktree 失败');
  return result.data || [];
}

export async function gitRemoveWorktree(repoPath: string, targetPath: string, deleteBranch: boolean): Promise<GitWorktreeRemoval> {
  const result: GitResult<GitWorktreeRemoval> = await invoke('git_remove_worktree', { repoPath, targetPath, deleteBranch });
  if (!result.success || !result.data) throw gitFailure(result, '移除 Git Worktree 失败');
  return result.data;
}

export async function gitStageFile(repoPath: string, filePath: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invokeNativeOperation('git_stage_file', { repoPath, filePath, workspacePath, executionMode }, signal);
  if (!result.success) throw gitFailure(result, '接受文件失败');
  return result.data || '';
}

export async function gitDiscardFile(repoPath: string, filePath: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<string> {
  const result: GitResult<string> = await invokeNativeOperation('git_discard_file', { repoPath, filePath, workspacePath, executionMode }, signal);
  if (!result.success) throw gitFailure(result, '拒绝文件失败');
  return result.data || '';
}

export async function gitDiscardUnstagedFile(repoPath: string, filePath: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_discard_unstaged_file', { repoPath, filePath, workspacePath });
  if (!result.success) throw gitFailure(result, 'Failed to discard unstaged changes');
  return result.data || '';
}

export async function gitDiffHunks(repoPath: string, filePath: string, workspacePath?: string): Promise<GitDiffHunk[]> {
  const result: GitResult<GitDiffHunk[]> = await invoke('git_diff_hunks', { repoPath, filePath, workspacePath });
  if (!result.success) throw gitFailure(result, '读取变更块失败');
  return result.data || [];
}

export async function gitAcceptHunk(repoPath: string, filePath: string, hunkIndex: number, hunkFingerprint: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_accept_hunk', { repoPath, filePath, hunkIndex, hunkFingerprint, workspacePath });
  if (!result.success) throw gitFailure(result, '接受变更块失败');
  return result.data || '';
}

export async function gitRejectHunk(repoPath: string, filePath: string, hunkIndex: number, hunkFingerprint: string, workspacePath?: string): Promise<string> {
  const result: GitResult<string> = await invoke('git_reject_hunk', { repoPath, filePath, hunkIndex, hunkFingerprint, workspacePath });
  if (!result.success) throw gitFailure(result, '拒绝变更块失败');
  return result.data || '';
}
