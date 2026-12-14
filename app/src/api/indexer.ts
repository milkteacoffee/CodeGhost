// ══════════════════════════════════════════════════
// 文件索引 API - 用于 @ 引用系统
// ══════════════════════════════════════════════════

import { invoke } from '@tauri-apps/api/core';

export interface FileInfo {
  path: string;
  relative_path: string;
  file_name: string;
  is_dir: boolean;
  size: number;
}

export interface SymbolInfo {
  name: string;
  kind: string;
  relative_path: string;
  line: number;
  signature: string;
  column?: number;
  end_line?: number;
  container?: string | null;
  precision?: 'exact' | 'heuristic';
  signature_omitted_chars?: number;
}

export interface LanguageIndexSummary {
  language: string;
  support: 'exact' | 'heuristic' | 'text';
  files: number;
  symbols: number;
  heuristic_files: number;
  warning_files?: number;
  limited_files: number;
}

export interface IndexStatus {
  workspace_path: string;
  files: number;
  symbols: number;
  changed_files: number;
  lines?: number;
  last_updated_ms: number;
  languages?: LanguageIndexSummary[];
  skipped_files?: number;
  warnings?: string[];
  /** 当前应用进程内的精确符号查询缓存计数，不代表向量或语义检索命中。 */
  symbol_query_cache_hits?: number;
  symbol_query_cache_misses?: number;
}

export interface ReferenceInfo {
  relative_path: string;
  line: number;
  preview: string;
  is_definition: boolean;
  column?: number;
  confidence?: 'semantic' | 'syntactic' | 'textual';
  preview_omitted_chars?: number;
}

export function refreshWorkspaceIndex(workspacePath?: string): Promise<IndexStatus> {
  return invoke<IndexStatus>('refresh_workspace_index', { workspacePath });
}

export function findSymbolReferences(symbol: string, maxResults = 200, workspacePath?: string): Promise<ReferenceInfo[]> {
  return invoke<ReferenceInfo[]>('find_symbol_references', { symbol, maxResults, workspacePath });
}

export function searchSymbols(query: string, maxResults = 100, workspacePath?: string): Promise<SymbolInfo[]> {
  return invoke<SymbolInfo[]>('search_symbols', { query, maxResults, workspacePath });
}

/**
 * 搜索文件（模糊匹配）
 */
export async function searchFiles(
  workspacePath: string,
  query: string,
  maxResults?: number,
): Promise<FileInfo[]> {
  return invoke<FileInfo[]>('search_files', {
    workspacePath,
    query,
    maxResults,
  });
}

/**
 * 列出目录下所有文件（递归）
 */
export async function listDirectoryFiles(dirPath: string, workspacePath?: string): Promise<FileInfo[]> {
  return invoke<FileInfo[]>('list_directory_files', {
    dirPath,
    workspacePath,
  });
}

/**
 * Glob 模式搜索
 * 例如: **.ts 搜索所有 TypeScript 文件
 */
export async function globSearch(
  workspacePath: string,
  pattern: string,
): Promise<FileInfo[]> {
  return invoke<FileInfo[]>('glob_search', {
    workspacePath,
    pattern,
  });
}
