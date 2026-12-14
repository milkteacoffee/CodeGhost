import { invoke } from '@tauri-apps/api/core';

export interface ProjectCheck {
  label: string;
  cmd: string;
  args: string[];
  source: string;
}

export function discoverProjectChecks(changedFiles: string[] = [], workspacePath?: string): Promise<ProjectCheck[]> {
  return invoke<ProjectCheck[]>('discover_project_checks', { changedFiles: changedFiles.slice(0, 64), workspacePath });
}

export interface ProjectCheckReport {
  checks: ProjectCheck[];
  unavailable: Array<{ check: ProjectCheck; reason: string; requirement: string }>;
  complete?: boolean;
  omitted_checks?: number;
}

export function discoverProjectCheckReport(changedFiles: string[] = [], workspacePath?: string): Promise<ProjectCheckReport> {
  return invoke<ProjectCheckReport>('discover_project_check_report', { changedFiles: changedFiles.length > 64 ? [] : changedFiles, workspacePath });
}

/** 报告来自项目清单，按数据展示；空数组不代表验证通过。 */
export function verificationDiscoverySummary(value: unknown): string {
  const report = (Array.isArray(value) ? { checks: value, unavailable: [] } : value) as ProjectCheckReport | null;
  if (!report || !Array.isArray(report.checks) || !Array.isArray(report.unavailable)) {
    return '检查发现失败：先读取项目清单并确认可执行环境，再选择最小相关验证。';
  }
  return JSON.stringify({
    available_checks: report.checks,
    unavailable_checks: report.unavailable,
    ...(report.complete === false || report.omitted_checks ? { complete: false, omitted_checks: report.omitted_checks, instruction: '检查发现达到上限，合同不完整；改动保持未验证，请缩小任务范围后重新发现。' } : {}),
    status: report.complete === false || report.omitted_checks ? 'discovery_incomplete' : report.checks.length ? 'checks_available' : report.unavailable.length ? 'environment_missing' : 'no_checks_discovered',
  });
}

export interface Toolchain {
  name: string;
  available: boolean;
  version: string | null;
}

export function detectToolchains(): Promise<Toolchain[]> {
  return invoke<Toolchain[]>('detect_toolchains', {});
}
