const interruptions = new WeakSet<Error>();

export function markStreamInterruption(error: Error): Error {
  interruptions.add(error);
  return error;
}

const LOCAL_READS = new Set([
  'read_file', 'read_files', 'list_dir', 'list_project_files', 'get_cwd', 'get_runtime_environment',
  'search_files', 'search_content', 'search_symbols', 'find_references', 'search_code', 'project_overview',
  'call_hierarchy', 'git_status', 'git_diff', 'git_list_files', 'git_list_branches', 'git_list_commits',
  'read_skill', 'read_skill_resource', 'list_skills', 'read_tool_output', 'command_exists', 'discover_project_checks',
]);

export const READ_STAGE_RECOVERY_PROMPT = '本地连接恢复：上一条模型响应在完整结束前中断，其中的正文和工具调用均未被接受或执行。之前已经完成的只读工具结果仍在上文，请依据这些实际结果继续当前项目任务，不要重新读取已经完整读取且未变化的文件。禁止把中断回复当作已完成的修改或验证；下一步写入和命令仍遵循原有审批与预算。';

export function createReadStageRecovery() {
  let safe = true;
  let completedReads = 0;
  let recovered = false;
  return {
    attempted(name: string) { if (!LOCAL_READS.has(name)) safe = false; },
    completed(name: string, success: boolean) { if (success && LOCAL_READS.has(name)) completedReads++; },
    recover(error: unknown, signal?: AbortSignal): boolean {
      if ((error as { providerReconnectHandled?: boolean })?.providerReconnectHandled || signal?.aborted || !safe || !completedReads || recovered || !(error instanceof Error) || !interruptions.has(error)) return false;
      recovered = true;
      return true;
    },
  };
}
