import { invoke } from '@tauri-apps/api/core';

export type ContainerProposal = { engine: 'docker' | 'podman'; executable: string; endpoint: string; image: string; uid: number; gid: number };
export type ShellBackend = { backend: 'local' } | ({ backend: 'container'; sha256: string } & ContainerProposal);
export type ContainerRun = { name: string; containerId?: string | null; startConflict?: boolean; state: 'prepared' | 'running' | 'unknown' | 'exited' | 'not-started'; createdAt: number; timeoutSecs: number; exitCode: number | null; cleanupComplete: boolean };
export type ShellBackendStatus = { config: ShellBackend; runs: ContainerRun[] };
export const shellBackend = {
  status: () => invoke<ShellBackendStatus>('shell_backend_status'),
  prepare: (proposal: ContainerProposal) => invoke<ShellBackend>('shell_backend_prepare', { proposal }),
  save: (config: ShellBackend) => invoke<void>('shell_backend_save', { config }),
  reconcile: (stop = false) => invoke<ContainerRun[]>('shell_backend_reconcile', { stop }),
  releaseConflict: (name: string, id: string) => invoke<void>('shell_backend_release_conflict', { name, id }),
};
export function containerPending(run: ContainerRun) {
  return ['prepared', 'running', 'unknown'].includes(run.state) && !(run.startConflict && run.cleanupComplete);
}
