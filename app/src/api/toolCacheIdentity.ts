import { invoke } from '@tauri-apps/api/core';
import type { ToolCall } from './tools';

export interface Stamp { workspace: string; fingerprint: string }

export function freshKey(call: ToolCall): string | undefined {
  const args = call.arguments;
  if (['git_status', 'list_dir'].includes(call.name)) {
    const field = call.name === 'git_status' ? 'repo_path' : 'path';
    if (Object.keys(args).some(key => key !== field)) return undefined;
    const path = args[field];
    if (path !== undefined && (typeof path !== 'string' || !path.trim() || path.length > 4096)) return undefined;
    return JSON.stringify([call.name, path ?? null]);
  }
  const specs: Record<string, { fields: string[]; text?: string; ranges: Record<string, [number, number]> }> = {
    git_diff: { fields: ['repo_path', 'file_path', 'staged'], ranges: {} },
    git_list_files: { fields: ['repo_path', 'limit'], ranges: { limit: [1, 20000] } },
    git_list_branches: { fields: ['repo_path', 'limit'], ranges: { limit: [1, 2000] } },
    search_symbols: { fields: ['query', 'max_results'], text: 'query', ranges: { max_results: [1, 500] } },
    find_references: { fields: ['symbol', 'max_results'], text: 'symbol', ranges: { max_results: [1, 500] } },
    search_code: { fields: ['query', 'limit', 'path_prefix', 'refresh'], text: 'query', ranges: { limit: [1, 30] } },
    project_overview: { fields: ['max_depth'], ranges: { max_depth: [1, 4] } },
    call_hierarchy: { fields: ['symbol', 'direction', 'max_depth', 'limit'], text: 'symbol', ranges: { max_depth: [1, 4], limit: [1, 200] } },
  };
  if (!Object.hasOwn(specs, call.name)) return undefined;
  const spec = specs[call.name];
  if (Object.keys(args).some(key => !spec.fields.includes(key))) return undefined;
  if (spec.text && (typeof args[spec.text] !== 'string' || !args[spec.text].trim() || args[spec.text].length > 4096)) return undefined;
  if (call.name === 'git_diff' || call.name === 'git_list_files' || call.name === 'git_list_branches') {
    const fields = call.name === 'git_diff' ? ['repo_path', 'file_path'] : ['repo_path'];
    for (const field of fields) {
      const value = args[field];
      if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 4096)) return undefined;
    }
    if (call.name === 'git_diff' && args.staged !== undefined && typeof args.staged !== 'boolean') return undefined;
  }
  for (const [field, [min, max]] of Object.entries(spec.ranges)) {
    const value = args[field];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < min || value > max)) return undefined;
  }
  if (args.path_prefix !== undefined && (typeof args.path_prefix !== 'string' || args.path_prefix.length > 4096)) return undefined;
  if (call.name === 'search_code' && args.refresh !== undefined && typeof args.refresh !== 'boolean') return undefined;
  if (args.direction !== undefined && !['incoming', 'outgoing'].includes(args.direction)) return undefined;
  // Preserve omitted/explicit options and path spelling; never mutate or merge different query windows.
  return JSON.stringify([call.name, ...spec.fields.map(field => args[field] ?? null)]);
}

/** Host must re-check workspace/path authority on every probe. Unsupported/ambiguous probes disable reuse. */
export async function probeReadFile(workspacePath: string, path: string): Promise<Stamp | undefined> {
  const raw = await invoke<any>('capture_task_snapshot', { workspacePath, paths: [path] });
  const data = raw?.success === true ? raw.data : raw;
  if (raw?.success === false) return undefined;
  const workspace = raw?.success === true ? data?.cache_workspace_identity : data?.workspaceIdentity;
  const files = data?.files;
  if (typeof workspace !== 'string' || !workspace || !Array.isArray(files) || files.length !== 1
    || files[0]?.path !== path || typeof files[0]?.fingerprint !== 'string') return undefined;
  const fingerprint = files[0].fingerprint.replace(/^sha256:/, '');
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) return undefined;
  return { workspace, fingerprint };
}
export function readFileKey(call: ToolCall): string | undefined {
  if (call.name !== 'read_file' || typeof call.arguments?.path !== 'string' || !call.arguments.path
    || call.arguments.path.length > 4096) return undefined;
  // Do not normalize paths across layouts or mutate caller arguments. Unknown fields disable caching.
  if (Object.keys(call.arguments).some(item => !['path', 'start_line', 'line_count', 'start_column'].includes(item))) return undefined;
  const fields = ['start_line', 'line_count', 'start_column'] as const;
  if (fields.some(field => call.arguments[field] !== undefined && (!Number.isSafeInteger(call.arguments[field]) || call.arguments[field] < 1))) return undefined;
  return JSON.stringify([call.name, call.arguments.path, ...fields.map(field => call.arguments[field] ?? null)]);
}

export function directoryKey(call: ToolCall): string | undefined {
  if (call.name !== 'list_dir' || typeof call.arguments.path !== 'string' || !call.arguments.path.trim()
    || call.arguments.path.length > 4096 || Object.keys(call.arguments).some(field => field !== 'path')) return undefined;
  return JSON.stringify(['list_dir', call.arguments.path]);
}

export async function probeDirectory(workspacePath: string, path: string): Promise<Stamp | undefined> {
  const raw = await invoke<any>('capture_directory_snapshot', { workspacePath, path });
  if (raw?.success === false) return undefined;
  const data = raw?.success === true ? raw.data : raw;
  if (data?.version !== 1 || data.workspacePath !== workspacePath || data.path !== path
    || typeof data.workspaceIdentity !== 'string' || !data.workspaceIdentity || data.workspaceIdentity.length > 16384
    || typeof data.directoryIdentity !== 'string' || !data.directoryIdentity || data.directoryIdentity.length > 16384
    || !Number.isSafeInteger(data.entries) || data.entries < 0 || data.entries > 4096
    || typeof data.fingerprint !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(data.fingerprint)) return undefined;
  return { workspace: JSON.stringify(['directory-list-v1', data.workspaceIdentity, data.directoryIdentity]),
    fingerprint: data.fingerprint.slice(7) };
}
