// ══════════════════════════════════════════════════
// CodeGhost · Agent 命令与工具判定（纯函数）
//
// 从 agent.ts 拆出：这些函数不碰运行状态、不发请求、不读磁盘，
// 只根据「工具名 + 参数」判断权限、检查点目标与验证命令。
// 它们同时被检查点接线、验证闭环和权限策略用到，放在核心循环文件里
// 会让每次改动都要通读 1800 行。
//
// 迁移方式遵循仓库既有约定（见 agentTypes / agentPrompts 的先例）：
// 函数搬到这里，agent.ts 继续 re-export，调用方零改动。
// ══════════════════════════════════════════════════
import type { ToolCall } from './tools';
import { GENERATION_TOOL_NAMES, generationTargets } from './generation/pipeline';

/** 会覆盖文件内容的工具：这些是检查点必须记录原内容的对象。 */
const CHECKPOINT_FILE_TOOLS = new Set(['write_file', 'write_binary_file', 'replace_text', 'delete_file']);

/** 会改动工作区文件的工具：改动后必须重新验证。 */
const WORKSPACE_FILE_MUTATION_TOOLS = new Set([
  ...GENERATION_TOOL_NAMES,
  'write_file',
  'write_binary_file',
  'replace_text',
  'delete_file',
  'create_dir',
  'remove_empty_dir',
  'git_discard_file',
  'batch_replace',
  'rename_symbol',
  'dispatch_subagents',
]);

/** 按路径加载目录级规则的写工具。 */
const SCOPED_MUTATION_TOOLS = new Set(['write_file', 'write_binary_file', 'replace_text', 'delete_file', 'create_dir', 'remove_empty_dir']);

/** 会真实访问指定 MCP Server 的工具：受自定义 Agent 的 Server 绑定约束。 */
export const MCP_SERVER_SCOPED_TOOLS = new Set(['mcp_call_tool', 'mcp_read_resource', 'mcp_get_prompt']);

/**
 * 计算该调用需要预先记录原内容的文件。
 * 只接受明确的文件路径：命令/进程工具的 cwd 是目录，塞进快照会变成「记录一个目录」。
 */
export function checkpointTargets(call: ToolCall): string[] {
  if (GENERATION_TOOL_NAMES.has(call.name)) return generationTargets(call);
  if (call.name === 'batch_replace') return Array.isArray(call.arguments.edits)
    ? [...new Set<string>(call.arguments.edits.map((edit: { path?: unknown }) => edit?.path).filter((path: unknown): path is string => typeof path === 'string'))] : [];
  if (call.name === 'dispatch_subagents') return Array.isArray(call.arguments.tasks)
    ? [...new Set<string>(call.arguments.tasks.flatMap((task: { paths?: string[] }) => Array.isArray(task?.paths) ? task.paths : []))] : [];
  if (!CHECKPOINT_FILE_TOOLS.has(call.name)) return [];
  const raw = typeof call.arguments?.path === 'string' ? call.arguments.path.trim() : '';
  if (!raw) return [];
  // 以分隔符结尾表示目录意图；单独一个 . 也是目录，都不能当成文件记录。
  if (/[\\/]$/.test(raw)) return [];
  const normalized = raw.replace(/\\/g, '/');
  if (!normalized || normalized === '.' || normalized === './') return [];
  return [normalized];
}

export function assertAssetCheckpoint(toolName: string, state: { workspacePath?: string; isSubAgent?: boolean; failed: boolean; targets: string[]; recorded: ReadonlySet<string> }): void {
  if (toolName !== 'write_binary_file' && !GENERATION_TOOL_NAMES.has(toolName)) return;
  if (!state.workspacePath || state.isSubAgent || state.failed || !state.targets.length || state.targets.some(path => !state.recorded.has(path.replace(/\\/g, '/').trim()))) {
    throw new Error('素材写入必须先建立完整的原生检查点；当前未证明可回滚，未请求生成端点、未写入文件');
  }
}

/** 返回会影响目标文件内容的工具路径；命令只在明确指定子目录 cwd 时按该目录加载规则。 */
export function scopedMutationTarget(call: ToolCall): string | undefined {
  if (SCOPED_MUTATION_TOOLS.has(call.name)) {
    return typeof call.arguments?.path === 'string' && call.arguments.path.trim()
      ? call.arguments.path.trim()
      : undefined;
  }
  if (call.name === 'git_discard_file') {
    return typeof call.arguments?.file_path === 'string' && call.arguments.file_path.trim()
      ? call.arguments.file_path.trim()
      : undefined;
  }
  if (call.name === 'exec_command' || call.name === 'start_process') {
    return typeof call.arguments?.cwd === 'string' && call.arguments.cwd.trim()
      ? call.arguments.cwd.trim()
      : undefined;
  }
  return undefined;
}

/**
 * 将模型可能传入的“程序 参数”简写仅用于验证命令识别。
 * 实际执行仍保留原始 cmd/args，避免为了识别而重新解析用户命令。
 */
export function parseCommandInvocation(cmd: unknown, args: unknown): { executable: string; argv: string[] } | undefined {
  if (typeof cmd !== 'string') return undefined;
  const explicitArgs = args === undefined ? [] : args;
  if (!Array.isArray(explicitArgs) || explicitArgs.some(arg => typeof arg !== 'string')) return undefined;
  const tokens = explicitArgs.length > 0 ? [cmd, ...explicitArgs] : tokenizeCommand(cmd);
  if (!tokens.length) return undefined;
  const executable = tokens[0].split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  return { executable, argv: tokens.slice(1) };
}

export function tokenizeCommand(value: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value.trim())) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return tokens;
}

export function isVerificationCommand(call: ToolCall): boolean {
  if (call.name !== 'exec_command') return false;
  const invocation = parseCommandInvocation(call.arguments?.cmd, call.arguments?.args);
  if (!invocation) return false;
  const { executable, argv } = invocation;
  // 模型标记只用于自定义检查入口，不能覆盖宿主对版本/帮助等非检查命令的判定。
  if (isClearlyNonVerificationCommand(executable, argv)) return false;
  if (call.arguments.verification === true) return true;
  const first = argv[0];
  // 仅识别实际程序和子命令，不把输出文本或脚本字符串中的 test 当作验证。
  if (['pytest', 'vitest', 'jest', 'eslint', 'tsc'].includes(executable)) return true;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(executable)) {
    const script = first === 'run' || first === 'run-script' ? argv[1] : first;
    return typeof script === 'string' && /^(test|tests|lint|typecheck|check|build)(:[\w-]+)?$/.test(script);
  }
  if (executable === 'cargo') return ['test', 'check', 'clippy', 'build'].includes(first);
  if (executable === 'go') return ['test', 'vet', 'build'].includes(first);
  if (['python', 'python3', 'py'].includes(executable)) return first === '-m' && ['pytest', 'unittest'].includes(argv[1]);
  if (executable === 'node') return ['--test', '--check', '-c'].includes(first);
  if (executable === 'npx') return ['vitest', 'jest', 'eslint', 'tsc'].includes(first) && !argv.includes('--help') && !argv.includes('--version');
  return false;
}

export function isClearlyNonVerificationCommand(executable: string, argv: string[]): boolean {
  if (['echo', 'printf', 'write-output', 'write-host', 'true', 'false'].includes(executable)) return true;
  const first = argv[0];
  if (argv.some(arg => ['--version', '--help', '-h'].includes(arg))) return true;
  // 短参数必须按程序解释：pytest/cargo 的 -v 是 verbose，不能一律按版本查询拦截。
  if (['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun'].includes(executable) && first === '-v') return true;
  if (['tsc', 'vitest', 'jest', 'eslint'].includes(executable) && argv.includes('-v')) return true;
  if (['python', 'python3', 'py', 'cargo'].includes(executable) && first === '-V') return true;
  if (executable === 'npx' && isClearlyNonVerificationCommand(argv[0] ?? '', argv.slice(1))) return true;
  if (executable === 'go' && ['version', 'help', 'env'].includes(first)) return true;
  if (executable === 'cargo' && ['version', 'help'].includes(first)) return true;
  if (executable === 'git' && first === 'diff') return !argv.includes('--check') && !argv.includes('--exit-code');
  if (executable === 'git' && ['status', 'log', 'branch', 'show', 'version', 'help', 'rev-parse', 'ls-files', 'ls-tree', 'remote', 'describe'].includes(first)) return true;
  return false;
}

export function requiresWorkspaceVerification(toolName: string): boolean {
  return WORKSPACE_FILE_MUTATION_TOOLS.has(toolName);
}

export function isToolAllowed(name: string, allowedTools?: string[]): boolean {
  if (!allowedTools?.length || allowedTools.includes(name)) return true;
  return name === 'mcp_search_tools'
    && allowedTools.includes('mcp_list_tools')
    && allowedTools.includes('mcp_call_tool');
}

export function isMcpServerAllowed(serverId: string, allowedMcpServerIds?: string[]): boolean {
  return !allowedMcpServerIds?.length || allowedMcpServerIds.includes(serverId);
}

/** 该工具是否受 MCP Server 绑定约束；供权限与 Hook 侧复用，避免各写一份名单。 */
export function isMcpScopedTool(name: string): boolean {
  return MCP_SERVER_SCOPED_TOOLS.has(name);
}

/**
 * 操作级强制审批。执行模式、工作区 allow 规则和「本轮全部放行」均不能覆盖这些动作。
 * Shell 部分只识别直接命令形式，不等于操作系统级沙箱或任意脚本静态证明。
 */
export function mandatoryApprovalReason(call: ToolCall): string | undefined {
  const arguments_ = call.arguments ?? {};
  if (call.name === 'git_push') {
    const repository = typeof arguments_.repo_path === 'string' ? arguments_.repo_path.trim() : '';
    return repository ? `向远端推送仓库 ${repository}` : '向远端仓库推送';
  }
  if (call.name === 'remove_empty_dir') {
    const path = typeof arguments_.path === 'string' ? arguments_.path.trim() : '';
    return path ? `删除空目录 ${path}` : '删除空目录';
  }
  if (call.name === 'delete_file') {
    const path = typeof arguments_.path === 'string' ? arguments_.path.trim() : '';
    return path ? `删除文件 ${path}` : '删除文件';
  }
  if (call.name === 'git_discard_file') {
    const path = typeof arguments_.file_path === 'string' ? arguments_.file_path.trim() : '';
    return path ? `丢弃 Git 文件改动 ${path}` : '丢弃 Git 文件改动';
  }
  if (call.name === 'mcp_call_tool') {
    const rawToolName = typeof arguments_.tool_name === 'string' ? arguments_.tool_name : '';
    const toolName = rawToolName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLocaleLowerCase();
    if (/(?:^|[_\s-])(?:delete|remove|drop|truncate|push|publish|deploy|shell|terminal|command|script|install|create|update|modify|write|execute|send|transfer|payment|submit|apply)(?:$|[_\s-])/.test(toolName)) {
      const server = typeof arguments_.server_id === 'string' ? arguments_.server_id.trim() : '';
      return `调用可能产生危险副作用的 MCP 工具${server ? ` ${server}` : ''}/${toolName || '未知工具'}`;
    }
  }
  if (call.name !== 'exec_command') return undefined;

  const invocation = parseCommandInvocation(arguments_.cmd, arguments_.args);
  if (!invocation) return undefined;
  const command = [invocation.executable, ...invocation.argv].join(' ').replace(/\s+/g, ' ').trim();
  if (/\bgit(?:\.exe)?\b[\s\S]*\bpush\b/i.test(command)) return 'Shell 命令包含 Git 远程推送';
  if (/\b(?:rm|del)(?:\.exe)?\s+(?:-[a-z]*r[a-z]*\b|--recursive\b)/i.test(command)
    || /\bdel(?:\.exe)?\b[^;&|]*\/s\b/i.test(command)
    || /\b(?:rmdir|rd)(?:\.exe)?\b[^;&|]*\/s\b/i.test(command)
    || /\b(?:remove-item|ri|rd)(?:\.exe)?\b[^;&|]*-(?:recurse|r)\b/i.test(command)
    || /\bfind(?:\.exe)?\b[^;&|]*\s-delete\b/i.test(command)
    || /\bgit(?:\.exe)?\s+clean\b[^;&|]*(?:\s--force\b|(?:^|\s)-[a-z]*f[a-z]*(?:\s|$))/i.test(command)
    || /\bgit(?:\.exe)?\s+reset\b[^;&|]*\s--hard\b/i.test(command)) {
    return 'Shell 命令包含递归删除或强制丢弃改动';
  }
  return undefined;
}

/** 单次批准绑定实际参数；Hook 改参后不能沿用旧批准或绕过新出现的危险操作。 */
export function mandatoryApprovalIdentity(call: ToolCall): string {
  return JSON.stringify([call.name, call.arguments]);
}

export function mandatoryApprovalStillValid(call: ToolCall, approvedIdentity?: string, originallyMandatory = false): boolean {
  return !originallyMandatory && !mandatoryApprovalReason(call) || approvedIdentity === mandatoryApprovalIdentity(call);
}

/** 强制审批只接受当前这一次的明确批准，拒绝「本轮全部放行」。 */
export function approvalDecisionAllows(
  decision: 'approve' | 'reject' | 'approve-all' | 'timeout',
  mandatory: boolean,
): boolean {
  return decision === 'approve' || (!mandatory && decision === 'approve-all');
}
