import { refreshWorkspaceIndex, type IndexStatus } from './indexer';
import { discoverProjectCheckReport, type ProjectCheckReport } from './verification';
import { sessionWorkspaceKey } from './sessionWorkspace';

export interface ProjectLanguageReport {
  workspacePath: string;
  index: IndexStatus | null;
  checks: ProjectCheckReport | null;
  indexError?: string;
  checksError?: string;
}

export function indexBelongsToWorkspace(index: IndexStatus | null | undefined, workspacePath: string): boolean {
  const key = sessionWorkspaceKey(workspacePath);
  return Boolean(index && key && key === sessionWorkspaceKey(index.workspace_path));
}

export async function loadProjectLanguageReport(workspacePath: string, dependencies = {
  index: refreshWorkspaceIndex, checks: discoverProjectCheckReport,
}): Promise<ProjectLanguageReport> {
  if (!workspacePath.trim()) throw new Error('请先选择项目文件夹');
  const [index, checks] = await Promise.allSettled([dependencies.index(workspacePath), dependencies.checks([], workspacePath)]);
  const matches = index.status === 'fulfilled' && indexBelongsToWorkspace(index.value, workspacePath);
  return { workspacePath, index: matches && index.status === 'fulfilled' ? index.value : null,
    checks: checks.status === 'fulfilled' ? checks.value : null,
    indexError: index.status === 'rejected' ? String(index.reason) : !matches ? '索引来自其他项目，已拒绝显示' : undefined,
    checksError: checks.status === 'rejected' ? String(checks.reason) : undefined };
}

export function projectLanguageSummary(index: IndexStatus | null | undefined, workspacePath: string): string {
  if (!indexBelongsToWorkspace(index, workspacePath)) return '项目识别尚未完成';
  if (!index?.languages) return '当前宿主未提供语言统计，请更新后刷新';
  const languages = index.languages.filter(entry => entry.support !== 'text').map(entry => entry.language);
  return languages.length ? `项目语言：${languages.join(' + ')}` : '尚未索引到编程语言文件';
}
