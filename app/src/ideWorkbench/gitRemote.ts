import type { GitRemoteRequest, GitResult } from '../api/git';
import { redactGitPushOutput } from '../api/gitPushDiagnostics';
import { request } from './protocol';

/** IDE 手动入口绑定宿主项目；写操作由宿主队列和跨进程项目租约串行执行。 */
export async function ideGitRemote(command: 'git_clone' | 'git_pull', input: GitRemoteRequest): Promise<string> {
  const response = await request<{ result: GitResult<string> }>('inspect', {
    operation: 'workspace', payload: { action: 'gitRemote', command, request: input },
  });
  if (!response.result?.success) { throw new Error(redactGitPushOutput(response.result?.error || 'Git 下载未确认成功，请检查目标目录。')); }
  return redactGitPushOutput(response.result.data || 'Git 操作已完成');
}
