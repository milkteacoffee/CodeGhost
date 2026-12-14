// CodeGhost · 工作区偏好与会话绑定规则

export const MAX_RECENT_WORKSPACES = 8;

/** 需求只作为单层目录名，不允许路径或 Windows 设备名。 */
export function deriveProjectFolderName(text: string): string {
  let name = Array.from(text.normalize('NFKC')
    .replace(/^(?:请)?(?:帮我)?(?:做一个|做个|创建一个|制作一个)/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ').trim()).slice(0, 48).join('')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!name) name = '未命名项目';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `项目-${name}`;
  return Array.from(name).slice(0, 48).join('').replace(/[.\s]+$/g, '');
}

/** 自动创建仅用于未绑定目录的新任务，续做和队列必须保持原目录身份。 */
export function canAutoCreateWorkspace(input: { hasSession: boolean; retry: boolean; queued: boolean; path: string }): boolean {
  return !input.hasSession && !input.retry && !input.queued && !input.path;
}

/** 格式检查不替代后端对目录存在性及授权的验证。 */
export function parseWorkspacePathInput(input: string): string {
  let path = input.trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  if (!path || /[\x00-\x1f\x7f]/.test(path)) throw new Error('请输入有效的本地目录绝对路径');
  if (!/^[a-zA-Z]:[\\/]/.test(path) && !/^\\\\[^\\]+\\[^\\]+/.test(path) && !/^\/(?!\/)/.test(path)) {
    throw new Error('请输入绝对路径，例如 D:\\Projects\\Demo；不支持网址或相对路径');
  }
  return path;
}

export type WorkspaceSelectionSource = 'session' | 'explicit' | 'default' | 'none';

/** 仅用于已验证的新草稿目录；切换分类不创建新草稿或改变其输入身份。 */
export function draftWorkspaceSelection(verifiedPath: string): { draftKind: 'default' | 'project'; draftWorkspacePath: string } {
  const path = verifiedPath.trim();
  return { draftKind: path ? 'project' : 'default', draftWorkspacePath: path };
}

export interface WorkspaceResolutionInput {
  hasSession: boolean;
  draftKind?: 'default' | 'project';
  sessionWorkspacePath?: string;
  draftWorkspacePath?: string;
  /** 仅当前草稿明确选择/创建的目录可覆盖默认入口，历史残留路径不能覆盖。 */
  allowDefaultWorkspaceOverride?: boolean;
  defaultWorkspacePath?: string;
}

export interface WorkspaceResolution {
  path: string;
  source: WorkspaceSelectionSource;
}

export interface WorkspaceFailureState {
  defaultWorkspacePath: string;
  recentWorkspacePaths: string[];
}

/** 用于比较工作区路径，不改变实际保存的规范路径。 */
export function workspacePathKey(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/\\/g, '/');
  if (/^[a-zA-Z]:\/$/.test(normalized)) return normalized.toLocaleLowerCase();
  return normalized.replace(/\/+$/, '').toLocaleLowerCase();
}

/** 把本次使用的工作区移到最近列表首位，并去除大小写/分隔符差异造成的重复。 */
export function rememberWorkspacePath(paths: string[], path: string): string[] {
  const value = path.trim();
  if (!value) return sanitizeWorkspacePaths(paths);
  const key = workspacePathKey(value);
  const next = [value, ...sanitizeWorkspacePaths(paths).filter(item => workspacePathKey(item) !== key)];
  return next.slice(0, MAX_RECENT_WORKSPACES);
}

/** 读取本地偏好时只接受有限数量的非空字符串，避免损坏数据污染工作区菜单。 */
export function sanitizeWorkspacePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const keys = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const path = item.trim();
    const key = workspacePathKey(path);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    result.push(path);
    if (result.length >= MAX_RECENT_WORKSPACES) break;
  }
  return result;
}

/** 会话绑定优先，其次是本次新会话的显式选择，最后才使用默认工作区。 */
export function resolveWorkspacePath(input: WorkspaceResolutionInput): WorkspaceResolution {
  const sessionPath = input.sessionWorkspacePath?.trim() || '';
  if (input.hasSession && sessionPath) return { path: sessionPath, source: 'session' };

  const explicitPath = input.draftWorkspacePath?.trim() || '';
  if (!input.hasSession && (input.draftKind !== 'default' || input.allowDefaultWorkspaceOverride) && explicitPath) return { path: explicitPath, source: 'explicit' };
  if (!input.hasSession && input.draftKind === 'project') return { path: '', source: 'none' };

  const defaultPath = input.defaultWorkspacePath?.trim() || '';
  if (!input.hasSession && defaultPath) return { path: defaultPath, source: 'default' };

  return { path: '', source: 'none' };
}

/** 默认目录已经失效时清除它，并从最近列表移除同一路径；会话自己的绑定由会话层单独处理。 */
export function forgetUnavailableDefaultWorkspace(
  defaultWorkspacePath: string,
  recentWorkspacePaths: string[],
  unavailablePath: string,
): WorkspaceFailureState {
  const unavailableKey = workspacePathKey(unavailablePath);
  const defaultWorkspaceKey = workspacePathKey(defaultWorkspacePath);
  return {
    defaultWorkspacePath: unavailableKey && unavailableKey === defaultWorkspaceKey ? '' : defaultWorkspacePath.trim(),
    recentWorkspacePaths: sanitizeWorkspacePaths(recentWorkspacePaths)
      .filter(path => workspacePathKey(path) !== unavailableKey),
  };
}
