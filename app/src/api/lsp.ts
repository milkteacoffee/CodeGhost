import { invoke } from '@tauri-apps/api/core';
import { isAutomaticallyManagedLanguageServer, type LanguageServerConfig } from './agentSettings';
import { splitArgs } from './mcp';

export interface LanguageLocation {
  relative_path: string;
  line: number;
  column: number;
  preview: string;
  server_name: string;
  semantic: true;
}

interface LocationRequest {
  path: string;
  line: number;
  column?: number;
  workspacePath?: string;
  includeDeclaration?: boolean;
  maxResults?: number;
}

export function normalizeLanguageExtensions(value: string): string[] {
  return [...new Set(value
    .split(/[\s,;]+/)
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
    .map(item => item.startsWith('.') ? item : `.${item}`)
    .filter(item => /^\.[a-z0-9+_-]{1,20}$/.test(item)))];
}

export function languageServerForPath(configs: LanguageServerConfig[], path: string): LanguageServerConfig | undefined {
  const normalized = path.toLowerCase();
  const manual = configs.filter(server => !isAutomaticallyManagedLanguageServer(server)
    && normalizeLanguageExtensions(server.extensions).some(extension => normalized.endsWith(extension)));
  if (manual.length) return manual.find(server => server.enabled && server.command.trim());
  const matches = configs.filter(server => server.enabled
    && (!isAutomaticallyManagedLanguageServer(server) || server.autoDetected?.available === true)
    && server.command.trim()
    && normalizeLanguageExtensions(server.extensions).some(extension => normalized.endsWith(extension)));
  return matches.find(server => !isAutomaticallyManagedLanguageServer(server)) ?? matches[0];
}

function nativeRequest(server: LanguageServerConfig, request: LocationRequest): Record<string, unknown> {
  return {
    server_id: nativeServerId(server),
    name: server.name.trim() || '语言服务器',
    command: server.command.trim(),
    args: splitArgs(server.args),
    path: request.path,
    line: request.line,
    column: request.column ?? 1,
    workspace_path: request.workspacePath || null,
    include_declaration: request.includeDeclaration ?? true,
    max_results: request.maxResults ?? 100,
  };
}

export function findSemanticDefinition(server: LanguageServerConfig, request: LocationRequest): Promise<LanguageLocation[]> {
  return invoke<LanguageLocation[]>('lsp_definition', { request: nativeRequest(server, request) });
}

export function findSemanticReferences(server: LanguageServerConfig, request: LocationRequest): Promise<LanguageLocation[]> {
  return invoke<LanguageLocation[]>('lsp_references', { request: nativeRequest(server, request) });
}

function nativeServerId(server: LanguageServerConfig): string {
  return server.id.startsWith('auto-local-lsp-') && !isAutomaticallyManagedLanguageServer(server) ? 'manual-' + server.id : server.id;
}

export function findCompleteSemanticReferences(server: LanguageServerConfig, request: LocationRequest): Promise<LanguageLocation[]> {
  return invoke<LanguageLocation[]>('lsp_references', {
    request: { ...nativeRequest(server, request), max_results: 500, require_complete: true },
  });
}

export interface LanguageDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  code?: string;
  server_name: string;
}

export interface DiagnosticsRequest {
  path: string;
  workspacePath?: string;
  /** 等待诊断发布的毫秒数。 */
  waitMs?: number;
}

/**
 * 拉取单个文件的语言服务器诊断。
 * 诊断是服务器主动推送的通知，等不到就返回空数组——调用方不能把空结果当成"没有错误"。
 */
export function fetchFileDiagnostics(server: LanguageServerConfig, request: DiagnosticsRequest): Promise<LanguageDiagnostic[]> {
  return invoke<LanguageDiagnostic[]>('lsp_diagnostics', {
    request: {
      server_id: nativeServerId(server),
      name: server.name.trim() || '语言服务器',
      command: server.command.trim(),
      args: splitArgs(server.args),
      path: request.path,
      workspace_path: request.workspacePath || null,
      wait_ms: request.waitMs ?? 4_000,
    },
  });
}

export function disconnectLanguageServers(): Promise<void> {
  return invoke<void>('lsp_disconnect_all');
}
