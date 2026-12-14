import type { ToolCall, ToolResult } from './tools';
import { commandSucceeded } from './commandOutcome';

function target(path: unknown, workspace: string): string | undefined {
  if (typeof path !== 'string' || !path.trim() || !workspace.trim()) return undefined;
  const root = workspace.replace(/\\/g, '/').replace(/\/$/, '');
  const value = path.replace(/\\/g, '/');
  if (/[^\S ]|[<>|;&`$*?]/.test(value) || value.split('/').some(part => part === '..')) return undefined;
  const full = /^(?:[a-z]:\/|\/)/i.test(value) ? value : `${root}/${value.replace(/^\.\//, '')}`;
  const normalized = full.replace(/\/+/g, '/');
  const windows = /^[a-z]:\//i.test(root);
  const compare = windows ? normalized.toLowerCase() : normalized;
  const base = windows ? root.toLowerCase() : root;
  return compare.startsWith(`${base}/`) ? compare : undefined;
}

export function readCommandTarget(call: ToolCall, workspace: string): string | undefined {
  if (call.name !== 'exec_command' || call.arguments.verification === true) return undefined;
  const command = String(call.arguments.cmd ?? '').toLowerCase();
  if (!['cat', 'type', 'get-content'].includes(command)) return undefined;
  const args = call.arguments.args;
  if (!Array.isArray(args) || !args.every(value => typeof value === 'string')) return undefined;
  const positional = args.filter(value => !['-raw', '-path', '-literalpath'].includes(value.toLowerCase()));
  if (positional.length !== 1 || positional[0].startsWith('-')) return undefined;
  const cwd = call.arguments.cwd;
  if (cwd !== undefined && String(cwd).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase() !== workspace.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()) return undefined;
  return target(positional[0], workspace);
}

export function successfulReadTargets(call: ToolCall, result: ToolResult, workspace: string): string[] {
  if (call.name === 'exec_command' && commandSucceeded(call, result)) {
    const path = readCommandTarget(call, workspace);
    const stdout = result.result?.stdout;
    const truncated = typeof stdout === 'string'
      && /(?:\n\[CodeGhost：输出超过 1 MiB，后续内容已截断[^\n]*\]|\n…（输出已截断）)\s*$/.test(stdout);
    return path && typeof stdout === 'string' && !truncated && result.result?.truncated !== true
      && result.result?.output_truncated !== true ? [path] : [];
  }
  const entries = call.name === 'read_files' && Array.isArray(result.result?.files) ? result.result.files
    : call.name === 'read_file' && result.success ? [{ path: call.arguments.path, success: true, result: result.result }] : [];
  return entries.filter((entry: { success?: boolean; result?: unknown }) => entry.success && typeof entry.result === 'string')
    .map((entry: { path?: unknown }) => target(entry.path, workspace)).filter((path: string | undefined): path is string => Boolean(path));
}
