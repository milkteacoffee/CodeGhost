import { invoke } from '@tauri-apps/api/core';
import { deriveProjectFolderName } from './workspacePreferences';

export interface WorkspaceInfo {
  path: string;
  name: string;
  branch?: string;
  has_git: boolean;
}

export const WORKSPACE_CHANGED = 'codeghost:workspace-changed';

export async function getRuntimeEnvironment() {
  return invoke<{ os: string; architecture: string; path_separator: string; command_arguments: string; shell_assumed: boolean }>('get_runtime_environment');
}

/** 命令沙箱的真实可用性。available 为 false 时必须把 reason 原样展示给用户。 */
export interface CommandSandboxStatus {
  available: boolean;
  /** 用户是否开启了沙箱执行。启动时按真实探测结果取默认值：可用即开启，不可用保持关闭并给出原因。 */
  enabled: boolean;
  reason: string | null;
  capability_note: string;
  failure_policy: 'refuse' | 'run-unsandboxed';
}

/** 开启沙箱失败时的结果：applied 为 false 时开关必须回弹，不能显示成"已开启"。 */
export interface CommandSandboxToggleResult {
  enabled: boolean;
  applied: boolean;
  reason: string | null;
}

export async function getCommandSandboxStatus(): Promise<CommandSandboxStatus> {
  return invoke<CommandSandboxStatus>('command_sandbox_status');
}

/**
 * 开启/关闭命令沙箱。
 *
 * 后端会在开启前真探测一次，探测失败时返回 applied=false —— 前端必须据此回弹开关，
 * 否则界面上会出现「显示已开启、实际没沙箱」的假象，这正是沙箱功能最危险的失效方式。
 */
export async function setCommandSandboxEnabled(enabled: boolean): Promise<CommandSandboxToggleResult> {
  return invoke<CommandSandboxToggleResult>('command_sandbox_set_enabled', { enabled });
}

/**
 * 诊断面板用的沙箱状态：在任何环境都能安全调用。
 * Tauri 命令不可用（如浏览器预览）时退化为「不可用 + 原因」，
 * 而不是让整个诊断面板挂掉。
 */
export async function probeCommandSandboxStatus(): Promise<CommandSandboxStatus> {
  try {
    return await getCommandSandboxStatus();
  } catch (error) {
    return {
      available: false,
      enabled: false,
      reason: error instanceof Error ? error.message : '无法读取沙箱状态',
      capability_note: 'Windows 项目沙箱使用 AppContainer，禁止直接联网。系统对应用包开放的资源仍可读取。',
      failure_policy: 'refuse',
    };
  }
}

/** 只创建目录；授权与会话绑定由调用方在确认请求仍有效后执行。 */
export async function createProjectWorkspace(name: string): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('create_project_workspace', { name });
}

/** 创建期间切换了会话时，不再授权或绑定过期目录。 */
export async function prepareProjectWorkspace(text: string, stillCurrent: () => boolean): Promise<WorkspaceInfo | null> {
  const created = await createProjectWorkspace(deriveProjectFolderName(text));
  if (!stillCurrent()) return null;
  const authorized = await authorizeWorkspace(created.path);
  return stillCurrent() ? authorized : null;
}

export async function getWorkspaceInfo(): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('get_workspace_info');
}

export async function getDefaultChatWorkspace(): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('get_default_chat_workspace');
}

export async function setWorkspaceRoot(path: string): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('set_workspace_root', { path });
}

/** 仅授权一个目录供任务使用，不改变当前会话的原生工作区。 */
export async function authorizeWorkspace(path: string): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('authorize_workspace', { path });
}

/** 显式只读参考授权：不改变当前工作区，也不能用参考目录执行命令或写入。 */
export async function authorizeReferenceWorkspace(path: string): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>('authorize_reference_workspace', { path });
}

export async function listReferenceWorkspaces(): Promise<WorkspaceInfo[]> {
  return invoke<WorkspaceInfo[]>('list_reference_workspaces');
}

export async function revokeReferenceWorkspace(path: string): Promise<void> {
  return invoke<void>('revoke_reference_workspace', { path });
}

export function notifyWorkspaceChanged(workspace: WorkspaceInfo) {
  window.dispatchEvent(new CustomEvent<WorkspaceInfo>(WORKSPACE_CHANGED, { detail: workspace }));
}
