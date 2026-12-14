import { persistentStorage } from './persistentKv';
import { invoke } from '@tauri-apps/api/core';

export type McpAuditOutcome = 'succeeded' | 'failed' | 'recovered';

export interface McpAuditEntry {
  id: string;
  timestamp: string;
  serverId: string;
  serverName: string;
  toolName: string;
  durationMs: number;
  outcome: McpAuditOutcome;
  detail: string;
}

const MCP_AUDIT_KEY = 'codeghost.mcp-audit.v1';
const MAX_MCP_AUDIT_ENTRIES = 100;

export interface McpAuditExport {
  schemaVersion: 1;
  product: 'CodeGhost';
  generatedAt: string;
  entries: Array<Pick<McpAuditEntry, 'timestamp' | 'serverName' | 'toolName' | 'durationMs' | 'outcome' | 'detail'>>;
}

export function listMcpAuditEntries(): McpAuditEntry[] {
  try {
    const parsed = JSON.parse(persistentStorage.getItem(MCP_AUDIT_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAuditEntry).slice(0, MAX_MCP_AUDIT_ENTRIES);
  } catch {
    return [];
  }
}

export function recordMcpAuditEntry(entry: Omit<McpAuditEntry, 'id' | 'timestamp'>): McpAuditEntry {
  const safe: McpAuditEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    serverId: entry.serverId.slice(0, 128),
    serverName: entry.serverName.slice(0, 120),
    toolName: entry.toolName.slice(0, 160),
    durationMs: Math.max(0, Math.min(86_400_000, Math.round(entry.durationMs))),
    outcome: entry.outcome,
    detail: entry.detail.slice(0, 160),
  };
  try {
    persistentStorage.setItem(MCP_AUDIT_KEY, JSON.stringify([safe, ...listMcpAuditEntries()].slice(0, MAX_MCP_AUDIT_ENTRIES)));
  } catch { /* 审计存储失败不能阻止工具调用 */ }
  try { window.dispatchEvent(new CustomEvent('codeghost:mcp-audit')); } catch { /* 非浏览器测试环境 */ }
  return safe;
}

export function clearMcpAuditEntries(): void {
  try { persistentStorage.removeItem(MCP_AUDIT_KEY); } catch { /* ignore */ }
  try { window.dispatchEvent(new CustomEvent('codeghost:mcp-audit')); } catch { /* 非浏览器测试环境 */ }
}

/** 只选择排障所需的摘要字段；本地记录 ID 与 Server 配置 ID 也不进入导出文件。 */
export function createMcpAuditExport(entries = listMcpAuditEntries()): McpAuditExport {
  return {
    schemaVersion: 1,
    product: 'CodeGhost',
    generatedAt: new Date().toISOString(),
    entries: entries.slice(0, MAX_MCP_AUDIT_ENTRIES).map(entry => ({
      timestamp: entry.timestamp,
      serverName: entry.serverName,
      toolName: entry.toolName,
      durationMs: entry.durationMs,
      outcome: entry.outcome,
      detail: entry.detail,
    })),
  };
}

export function exportMcpAudit(path: string, report: McpAuditExport): Promise<void> {
  return invoke<void>('export_mcp_audit', { path, report });
}

function isAuditEntry(value: unknown): value is McpAuditEntry {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<McpAuditEntry>;
  return typeof item.id === 'string'
    && typeof item.timestamp === 'string'
    && typeof item.serverId === 'string'
    && typeof item.serverName === 'string'
    && typeof item.toolName === 'string'
    && typeof item.durationMs === 'number'
    && ['succeeded', 'failed', 'recovered'].includes(item.outcome || '')
    && typeof item.detail === 'string';
}
