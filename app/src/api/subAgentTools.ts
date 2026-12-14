/**
 * 子 Agent 工具集常量。
 *
 * 独立成模块的原因：档位定义（subAgentProfiles）与分发逻辑（subAgentDispatch）
 * 都需要这些常量。若常量留在分发模块，档位模块引入它就会形成循环依赖，
 * 在 ESM 下表现为 "Cannot access '...' before initialization"。
 */

// 独立的最小白名单，不直接复用「只读」分类（其中包含 PTY resize 和 LSP 进程）。
export const SUB_AGENT_READ_TOOLS = ['search_knowledge', 'read_knowledge', 'read_file', 'read_files', 'read_tool_output', 'list_dir', 'list_project_files', 'search_files', 'search_content', 'search_symbols', 'find_references', 'search_code', 'project_overview', 'call_hierarchy', 'git_status', 'git_diff', 'web_search', 'web_fetch'] as const;
// 写子任务额外允许文件编辑和受父级审批约束的验证命令；不含 Git 写操作、MCP 与常驻进程工具。
export const SUB_AGENT_WRITE_TOOLS = ['write_file', 'replace_text', 'delete_file', 'create_dir', 'batch_replace', 'rename_symbol', 'exec_command', 'discover_project_checks', 'command_exists'] as const;
export const MAX_SUB_AGENT_WRITE_PARALLEL = 8;
export const MAX_SUB_AGENT_TASK_PATHS = 32;

/** 子任务工具集：只读为底，写任务再加编辑工具；始终与父授权取交集，只收紧不放大。 */
export function subAgentToolset(write: boolean, allowedTools?: string[]): string[] {
  const base = write ? [...SUB_AGENT_READ_TOOLS, ...SUB_AGENT_WRITE_TOOLS] : [...SUB_AGENT_READ_TOOLS];
  return base.filter(name => !allowedTools?.length || allowedTools.includes(name));
}
