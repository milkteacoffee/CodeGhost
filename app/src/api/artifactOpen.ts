import { invoke } from '@tauri-apps/api/core';
import type { TaskArtifact } from './artifacts';
import { primaryTaskArtifact } from './taskCompletion';

export type ArtifactFileAction = 'default' | 'openWith' | 'reveal';
export type ArtifactOpenOutcome = 'opened' | 'cancelled';
export interface ArtifactFileActions {
  default: boolean;
  openWith: boolean;
  reveal: boolean;
  notice?: string;
}

// Keep the native allowlist in artifact_open.rs aligned. Source, HTML and SVG
// deliberately require the user's application choice, regardless of association.
const DEFAULT_APP_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf',
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'ini',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'heic', 'tif', 'tiff',
  'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'wma', 'mp4', 'webm', 'mov', 'mkv', 'avi', 'wmv',
]);
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'com', 'scr', 'cpl', 'dll', 'sys', 'msi', 'msp', 'mst', 'msix', 'msixbundle',
  'appx', 'appxbundle', 'application', 'appref-ms', 'lnk', 'url', 'website', 'jar', 'class',
]);

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Matches portable-security.mjs's filename policy, plus local credential stores. */
function sensitivePath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').toLowerCase().split('/');
  return parts.some((part, index) => {
    if (/^\.env(?:\..*)?$/.test(part) && !/^\.env\.(?:example|sample|template)$/.test(part)) return true;
    if (/^(?:credentials?\.(?:json|ya?ml|toml|txt)|secrets?\.(?:json|ya?ml|toml)|.+\.(?:pem|p12|pfx|key))$/.test(part)) return true;
    if (['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.npmrc', '.pypirc', '.netrc', '.git-credentials', 'credentials', 'secrets.json', 'auth.json', 'tokens.json'].includes(part)) return true;
    return ['config', 'config.json', 'application_default_credentials.json', 'access_tokens.db'].includes(part)
      && ['.git', '.docker', 'gcloud'].includes(parts[index - 1]);
  });
}

// This is only UI preflight. Native code independently canonicalizes and checks
// the explicit authorized workspace and the existing regular file on every call.
function localPath(path: string): string | undefined {
  if (!path || path !== path.trim() || /[\x00-\x1f\x7f]/.test(path)) return undefined;
  let slashed = path.replace(/\\/g, '/');
  if (/^\/\/\?\/[a-z]:\//i.test(slashed)) slashed = slashed.slice(4);
  if (slashed.startsWith('//')) return undefined;
  const tail = /^[a-z]:\//i.test(slashed) ? slashed.slice(3) : slashed;
  if (/[:*?"<>|]/.test(tail)) return undefined;
  const parts = tail.split('/');
  if (parts.some(part => part === '..' || (part !== '.' && /[. ]$/.test(part))
    || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) return undefined;
  const normalized = slashed.replace(/\/(?:\.\/)+/g, '/').replace(/^(?:\.\/)+/, '');
  return /^(?:[a-z]:\/|\/)$/i.test(normalized) ? normalized : normalized.replace(/\/+$/, '');
}

export function isArtifactFile(artifact: TaskArtifact): artifact is TaskArtifact & { path: string } {
  return artifact.kind === 'change' && artifact.status === 'ok' && Boolean(artifact.path)
    && !/^(删除|新建目录|创建目录)/.test(artifact.detail ?? '');
}

/** Preserve preview priority, while including files without an inline preview. */
export function primaryOpenArtifact(artifacts: readonly TaskArtifact[]): TaskArtifact | undefined {
  return primaryTaskArtifact(artifacts) ?? artifacts.find(isArtifactFile);
}

export function artifactFileActions(artifact: TaskArtifact, workspacePath?: string): ArtifactFileActions {
  const deny = (notice: string): ArtifactFileActions => ({ default: false, openWith: false, reveal: false, notice });
  if (!isArtifactFile(artifact)) return deny('只有本轮成功生成或修改的文件可以打开。');
  const root = workspacePath && localPath(workspacePath);
  const path = localPath(artifact.path);
  if (!root || !/^(?:[a-z]:\/|\/)/i.test(root)) return deny('需要本轮成果所属的已授权项目文件夹。');
  if (!path) return deny('文件路径无效，只能打开项目文件夹内的本机文件。');
  if (sensitivePath(path)) return deny('敏感配置或凭据文件不能从成果卡片交给外部应用。');
  if (/^(?:[a-z]:\/|\/)/i.test(path)) {
    const windows = /^[a-z]:\//i.test(root);
    const comparedRoot = windows ? root.toLowerCase() : root;
    const comparedPath = windows ? path.toLowerCase() : path;
    const prefix = `${comparedRoot.replace(/\/+$/, '')}/`;
    if (!comparedPath.startsWith(prefix) || comparedPath === comparedRoot) return deny('文件必须位于本轮成果所属的项目文件夹内。');
  }
  const extension = extensionOf(path);
  if (EXECUTABLE_EXTENSIONS.has(extension)) {
    return { default: false, openWith: false, reveal: true, notice: '可在文件夹中定位此文件；成果卡片不会运行程序或快捷方式。' };
  }
  return { default: DEFAULT_APP_EXTENSIONS.has(extension), openWith: true, reveal: true };
}

export async function performArtifactFileAction(artifact: TaskArtifact, workspacePath: string | undefined, action: ArtifactFileAction): Promise<ArtifactOpenOutcome> {
  const policy = artifactFileActions(artifact, workspacePath);
  if (!policy[action]) throw new Error(policy.notice || '此文件需要选择应用查看，不能直接运行。');
  const command = { default: 'open_artifact_file', openWith: 'open_artifact_with', reveal: 'reveal_artifact_file' }[action];
  const result = await invoke<ArtifactOpenOutcome>(command, { path: artifact.path, workspacePath });
  if (result !== 'opened' && result !== 'cancelled') throw new Error('文件操作未完成，请重试。');
  return result;
}

/** Never echo an arbitrary native error (which could contain a local secret). */
export function artifactActionFailure(action: ArtifactFileAction): string {
  return action === 'default' ? '未能用默认应用打开。请确认文件仍在项目文件夹内，或点击“选择其他应用…”。'
    : action === 'openWith' ? '未能打开 Windows 应用选择窗口。请确认文件仍在项目文件夹内。'
      : '未能在文件夹中显示。请确认文件仍在本轮项目文件夹内。';
}
