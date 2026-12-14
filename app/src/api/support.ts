import { invoke } from '@tauri-apps/api/core';
import { buildEndpointStatsReport, type EndpointStatsReport } from './providerStats';
import { redactCredentialData } from './credentialRedaction';

export type SupportCheckStatus = 'passed' | 'warning' | 'failed';

export interface SupportCheck {
  id: string;
  label: string;
  status: SupportCheckStatus;
  detail: string;
  latencyMs?: number;
}

export interface SupportDiagnostics {
  schemaVersion: number;
  generatedAt: number;
  appVersion: string;
  runtimeVersion: string;
  platform: string;
  architecture: string;
  proxyConfigured: boolean;
  checks: SupportCheck[];
  endpointStats?: EndpointStatsReport;
}

export async function runSupportDiagnostics(workspacePath: string | undefined, productVersion: string): Promise<SupportDiagnostics> {
  const report = await invoke<SupportDiagnostics>('run_support_diagnostics', { workspacePath: workspacePath || null, productVersion });
  return redactCredentialData({ ...report, schemaVersion: 2, endpointStats: buildEndpointStatsReport() });
}

export function exportSupportDiagnostics(path: string, report: SupportDiagnostics): Promise<void> {
  return invoke<void>('export_support_diagnostics', { path, report: redactCredentialData(report) });
}
