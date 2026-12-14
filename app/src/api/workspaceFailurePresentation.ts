import { redactCredentialText as sanitizeCredentialText } from './credentialRedaction';

export interface WorkspaceFailurePresentation {
  summary: string;
  label: string;
  detail: string;
}

/** 只生成展示副本，不改原始错误或目录授权状态。 */
export function presentWorkspaceFailure(error: unknown): WorkspaceFailurePresentation {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return {
    summary: '这个文件夹打不开或不能写入。',
    label: '换一个文件夹',
    detail: sanitizeCredentialText(text || '未能打开或准备项目文件夹。'),
  };
}
