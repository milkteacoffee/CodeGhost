import { invoke } from '@tauri-apps/api/core';
import type { CommandResult } from './terminal';
import { sessionFileCache } from './sessionFileCache';
import { execCommand } from './terminal';
import { verificationDigest } from './verificationIdentity';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { redactGitPushOutput } from './gitPushDiagnostics';
import type { NativeExecutionMode } from '../data/types';
import type { ToolResult } from './tools';

export interface RemoteRefEvidence {
  repository: string; repoPath: string; remote: string; remoteDigest: string; ref: string; commit: string;
}
export interface BoundPushPlan { evidence: RemoteRefEvidence; ticket: string; destination: string }
export interface GitReceiptContext { workspace: string; signal?: AbortSignal; executionMode?: NativeExecutionMode }

/** 查询沿用本次原生执行授权、取消与超时，不向模型返回配置地址或认证输出。 */
async function gitRead(repo: string, args: string[], context: GitReceiptContext): Promise<string> {
  const result = await execCommand('git', ['-c', 'core.fsmonitor=false', ...args], repo, 15,
    { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GIT_OPTIONAL_LOCKS: '0' }, context.workspace, false, context.signal, context.executionMode);
  context.signal?.throwIfAborted();
  if (result.success !== true || result.exit_code !== 0 || result.cancelled || result.outcome_unknown
    || result.truncated || result.output_truncated) throw new Error('Git 推送身份或远端引用查询未完成；未重放推送');
  return result.stdout.trim();
}

function allowedRemote(url: string, workspace: string): boolean {
  if (!url || url.startsWith('-')) return false;
  for (let index = 0; index < url.length; index++) {
    const code = url.charCodeAt(index);
    if (code <= 32 || code === 127) return false;
  }
  if (/^(https|ssh):\/\//.test(url)) {
    const parsed = new URL(url);
    return !!parsed.hostname && !parsed.password && !parsed.search && !parsed.hash && (parsed.protocol !== 'https:' || !parsed.username);
  }
  if (/^(?:git@)?[A-Za-z0-9][A-Za-z0-9.-]*:[^/].*$/.test(url) && !/^[A-Za-z]:/.test(url)) return true;
  const root = sessionWorkspaceKey(workspace), path = sessionWorkspaceKey(url);
  return !!root && !!path && (path === root || path.startsWith(root + '/'));
}

async function remoteUrl(repo: string, remote: string, context: GitReceiptContext): Promise<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(remote)) throw new Error('推送远端名称无法安全绑定');
  const urls = (await gitRead(repo, ['remote', 'get-url', '--push', '--all', '--', remote], context)).split(/\r?\n/);
  if (urls.length !== 1 || !allowedRemote(urls[0], context.workspace)) throw new Error('可恢复推送仅支持单个无内嵌凭据的 HTTPS、SSH 或工作区内本地远端');
  return urls[0];
}

/** 宿主在审批前准备目标；模型参数中不携带凭据或原始远端地址。 */
export async function prepareBoundPush(repo: string, context: GitReceiptContext): Promise<BoundPushPlan> {
  context.signal?.throwIfAborted();
  const prepared = await invoke<{ ticket: string; repoPath: string; metadataPath: string; commit: string;
    remote: string; reference: string; remoteDigest: string; destination: string }>('prepare_git_push',
  { repoPath: repo, workspacePath: context.workspace, executionMode: context.executionMode });
  const evidence = { repository: verificationDigest(JSON.stringify([sessionWorkspaceKey(prepared.repoPath), sessionWorkspaceKey(prepared.metadataPath)])),
    repoPath: prepared.repoPath, remote: prepared.remote, remoteDigest: prepared.remoteDigest, ref: prepared.reference, commit: prepared.commit };
  if (!/^[a-f0-9]{64}$/.test(prepared.ticket) || !sessionWorkspaceKey(prepared.metadataPath) || !validRemoteEvidence(evidence)
    || typeof prepared.destination !== 'string' || prepared.destination.length>4096
    || !allowedRemote(prepared.destination,context.workspace) || verificationDigest(prepared.destination)!==prepared.remoteDigest) {
    throw new Error('原生推送准备回执无效，尚未推送');
  }
  const plan = { ticket: prepared.ticket, evidence, destination: prepared.destination };
  if (context.signal?.aborted) { await discardBoundPush(plan); context.signal.throwIfAborted(); }
  return plan;
}

export async function discardBoundPush(plan: BoundPushPlan): Promise<void> {
  await invoke('discard_git_push', { ticket: plan.ticket }).catch(() => undefined);
}

function validRef(ref: string): boolean {
  return /^refs\/heads\/[A-Za-z0-9_][A-Za-z0-9._/-]{0,240}$/.test(ref) && !ref.includes('..') && !ref.includes('//') && !ref.endsWith('/') && !ref.endsWith('.') && !ref.endsWith('.lock');
}

/** 旧日志仅携带可验证的目标摘要，不信任模型提供的“已发布”结论。 */
export function validRemoteEvidence(value: unknown): value is RemoteRefEvidence {
  if (!value || typeof value !== 'object') return false;
  const v = value as RemoteRefEvidence;
  return typeof v.repository === 'string' && typeof v.remoteDigest === 'string' && typeof v.commit === 'string'
    && /^[a-f0-9]{64}$/.test(v.repository) && /^[a-f0-9]{64}$/.test(v.remoteDigest)
    && typeof v.repoPath === 'string' && !!sessionWorkspaceKey(v.repoPath) && typeof v.remote === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(v.remote) && typeof v.ref === 'string' && validRef(v.ref)
    && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v.commit);
}

export async function runBoundPush(plan: BoundPushPlan, context: GitReceiptContext): Promise<ToolResult> {
  context.signal?.throwIfAborted();
  const commandId = crypto.randomUUID();
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => { cancellation ??= invoke('cancel_command', { commandId }).catch(() => undefined); };
  context.signal?.addEventListener('abort', cancel, { once: true });
  sessionFileCache.invalidate();
  try {
    const receipt = await invoke<{ notStarted: boolean; output: Omit<CommandResult, 'diagnostics' | 'test_failures'> }>(
      'execute_prepared_git_push', { ticket: plan.ticket, workspacePath: context.workspace, executionMode: context.executionMode, commandId });
    await cancellation;
    const result = receipt?.output;
    if (typeof receipt?.notStarted !== 'boolean' || !result || typeof result.success !== 'boolean'
      || typeof result.stdout !== 'string' || typeof result.stderr !== 'string'
      || !(result.exit_code === null || Number.isInteger(result.exit_code))) throw new Error('推送执行回执无效，请先核对原远端');
    const success = !receipt.notStarted && result.success && result.exit_code === 0 && !result.outcome_unknown && !result.cancelled;
    return { success, result: { ...result, stdout: redactGitPushOutput(result.stdout), stderr: redactGitPushOutput(result.stderr) },
      ...(receipt.notStarted ? { changed: false, commandNotStarted: true, error: redactGitPushOutput(result.stderr) }
        : !success ? { outcomeUnknown: true as const, error: '推送没有完整成功回执；恢复时仅查询原远端分支，禁止自动重放' } : {}) };
  } finally {
    context.signal?.removeEventListener('abort', cancel);
    sessionFileCache.invalidate();
  }
}

/** 只确认远端当前状态等于原目标；不推断写入者、不 fetch，也不修改本地引用。 */
export async function inspectRemoteRef(evidence: RemoteRefEvidence, context: GitReceiptContext): Promise<boolean> {
  if (!validRemoteEvidence(evidence)) throw new Error('远端核对证据格式无效');
  const repo = await gitRead(evidence.repoPath, ['rev-parse', '--show-toplevel'], context);
  const metadata = await gitRead(repo, ['rev-parse', '--absolute-git-dir'], context);
  if (verificationDigest(JSON.stringify([sessionWorkspaceKey(repo), sessionWorkspaceKey(metadata)])) !== evidence.repository) return false;
  const url = await remoteUrl(repo, evidence.remote, context);
  if (verificationDigest(url) !== evidence.remoteDigest) return false;
  const observed = await gitRead(repo, ['ls-remote', '--refs', '--', url, evidence.ref], context);
  return observed === evidence.commit + '\t' + evidence.ref;
}
