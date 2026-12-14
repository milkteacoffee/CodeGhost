import { invoke } from '@tauri-apps/api/core';
import { parseBatchReadFiles } from './batchFileRead';
import type { Stamp } from './toolCacheIdentity';
import type { ToolCall } from './tools';

const MAX_WORKSPACE_IDENTITY_CHARS = 16384;
const FILE_FINGERPRINT = /^(?:sha256:)?([a-f0-9]{64})$/;

export function readFilesKey(call: ToolCall): string | undefined {
  if (call.name !== 'read_files') return undefined;
  try { return JSON.stringify([call.name, parseBatchReadFiles(call.arguments)]); }
  catch { return undefined; }
}

export async function probeReadFiles(workspacePath: string, args: Record<string, unknown>): Promise<Stamp | undefined> {
  const paths = [...new Set(parseBatchReadFiles(args).map(file => file.path))];
  const raw = await invoke<any>('capture_task_snapshot', { workspacePath, paths });
  if (raw && Object.hasOwn(raw, 'success') && raw.success !== true) return undefined;
  const data = raw?.success === true ? raw.data : raw;
  const workspace = raw?.success === true ? data?.cache_workspace_identity : data?.workspaceIdentity;
  const files = data?.files;
  if (typeof workspace !== 'string' || !workspace || workspace.length > MAX_WORKSPACE_IDENTITY_CHARS
    || !Array.isArray(files) || files.length !== paths.length) return undefined;
  const fingerprints: [string, string][] = [];
  for (let index = 0; index < paths.length; index++) {
    const entry = files[index];
    const fingerprint = typeof entry?.fingerprint === 'string' ? FILE_FINGERPRINT.exec(entry.fingerprint) : null;
    if (entry?.path !== paths[index] || !fingerprint) return undefined;
    fingerprints.push([paths[index], fingerprint[1]]);
  }
  return { workspace, fingerprint: JSON.stringify(['read-files-v1', fingerprints]) };
}
