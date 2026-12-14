import { freshKey } from './toolCacheIdentity';
import type { ToolCall } from './tools';

const gitTools = new Set(['git_status', 'git_diff', 'git_list_files', 'git_list_branches']);
const indexTools = new Set(['search_symbols', 'find_references', 'search_code', 'project_overview', 'call_hierarchy']);

export function queryCacheScope(call: ToolCall): { kind: string; repoPath?: string } | undefined {
  if (!freshKey(call) || call.arguments.refresh === true) return undefined;
  if (gitTools.has(call.name)) return { kind: 'git', repoPath: call.arguments.repo_path ?? '.' };
  if (indexTools.has(call.name)) return { kind: 'index' };
  return undefined;
}
