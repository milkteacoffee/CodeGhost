import { invoke } from '@tauri-apps/api/core';
import type { Stamp } from './toolCacheIdentity';
import type { ToolCall } from './tools';
import { getStopUnconfirmed } from './executionFailure';

import { queryCacheScope } from './queryCacheScope';
export { queryCacheScope } from './queryCacheScope';
export interface QueryStamp extends Stamp { enumerated?: boolean; leases?: number; leaseRevision?: number; dependencyCommands?: number; index?: Record<string, unknown> }
export interface QueryProbeStats { enumerated: boolean; dependencyCommands: number }

export async function observeQueryIdentity(probe: typeof probeQuery, workspace: string, call: ToolCall,
  signal: AbortSignal | undefined, account: (stats: QueryProbeStats | undefined) => void): Promise<QueryStamp | undefined> {
  let stamp: QueryStamp | undefined;
  let reported: QueryProbeStats | undefined;
  try { stamp = await probe(workspace, call, stats => { reported = stats; }); }
  catch (error) { if (getStopUnconfirmed(error)) throw error; signal?.throwIfAborted(); }
  finally {
    if (!reported && typeof stamp?.enumerated === 'boolean' && Number.isSafeInteger(stamp.dependencyCommands)
      && stamp.dependencyCommands! >= 0 && stamp.dependencyCommands! <= 10) {
      reported = { enumerated: stamp.enumerated, dependencyCommands: stamp.dependencyCommands! };
    }
    account(reported);
  }
  signal?.throwIfAborted();
  return stamp;
}

export async function probeQuery(workspacePath: string, call: ToolCall, onProbe?: (stats: QueryProbeStats | undefined) => void): Promise<QueryStamp | undefined> {
  const scope = queryCacheScope(call);
  if (!scope) return undefined;
  const raw = await invoke<any>('capture_tool_identity', { request: { workspacePath, ...scope } });
  const data = raw?.success === true ? raw.data : raw;
  onProbe?.(typeof data?.enumerated === 'boolean' && Number.isSafeInteger(data?.dependencyCommands)
    && data.dependencyCommands >= 0 && data.dependencyCommands <= 10
    ? { enumerated: data.enumerated, dependencyCommands: data.dependencyCommands } : undefined);
  if (raw?.success === false || data?.version !== 1 || data.mode !== 'lease' || typeof data.workspace !== 'string'
    || !data.workspace || data.workspace.length > 16384
    || typeof data.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(data.fingerprint)
    || typeof data.enumerated !== 'boolean' || !Number.isSafeInteger(data.handles) || data.handles < 1 || data.handles > 2048
    || !Number.isSafeInteger(data.leaseRevision) || data.leaseRevision < 0) return undefined;
  if (scope.kind === 'index' && (!data.index || typeof data.index !== 'object' || Array.isArray(data.index)
    || !Number.isSafeInteger(data.index.snapshot_revision) || !Array.isArray(data.index.warnings))) return undefined;
  return { workspace: data.workspace, fingerprint: data.fingerprint, enumerated: data.enumerated, leases: data.handles, leaseRevision: data.leaseRevision,
    ...(Number.isSafeInteger(data.dependencyCommands) && data.dependencyCommands >= 0 && data.dependencyCommands <= 10
      ? { dependencyCommands: data.dependencyCommands } : {}),
    ...(scope.kind === 'index' ? { index: data.index } : {}) };
}
