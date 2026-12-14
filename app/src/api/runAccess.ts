import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './keyring';
import type { AgentOptions } from './agentTypes';

/** 离线夹具默认不签发真实权限；原生专项可显式打开真实授权通道。 */
export async function beginRunAccess(options: AgentOptions): Promise<string | undefined> {
  if (!isTauri() || typeof window !== 'undefined' && window.__CODEGHOST_TEST__ && !window.__CODEGHOST_NATIVE_RUN_ACCESS__) return;
  if (!options.workspacePath) return;
  const mode = options.mode || options.approvalPolicy || 'autoedit';
  const readOnly = options.interactionMode === 'chat' || options.readOnlySubAgent === true || options.hostReadOnly === true || mode === 'plan';
  const accessScope = readOnly || options.isSubAgent ? 'project' : options.accessScope ?? (mode === 'fullauto' ? 'machine' : 'project');
  return invoke<string>('begin_run_access', { request: { workspacePath: options.projectRootPath || options.workspacePath,
    runId: options.runId || crypto.randomUUID(), executionMode: mode, accessScope, readOnly,
    computer: !readOnly && !options.isSubAgent && options.computerAllowed === true,
    computerTarget: options.computerTarget } });
}

/** 原生检查停止时立即撤销，同时在整轮退出时再次幂等收口。 */
export async function revokeRunAccess(grant: string): Promise<void> { await invoke('revoke_run_access', { grant }); }
export const runAccessActive = (grant: string) => invoke<boolean>('run_access_active', { grant });

declare global { interface Window { __CODEGHOST_NATIVE_RUN_ACCESS__?: boolean } }
