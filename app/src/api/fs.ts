// ══════════════════════════════════════════════════
// 文件系统 API - 前端调用 Tauri 文件操作命令
// ══════════════════════════════════════════════════

import { invoke } from '@tauri-apps/api/core';
import { invokeNativeOperation } from './nativeOperation';
import type { NativeExecutionMode } from '../data/types';
import { fileEncoding, FILE_ENCODINGS } from './fileEncoding';

export interface FileInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified?: number;
}

export async function listProjectFiles(workspacePath: string, offset = 0, limit = 100, snapshot?: string) {
  if (!workspacePath.trim() || !Number.isInteger(offset) || offset < 0 || offset > 20000 || !Number.isInteger(limit) || limit < 1 || limit > 200
    || offset > 0 && !snapshot || snapshot !== undefined && !/^[a-f0-9]{64}$/.test(snapshot)) throw new Error('无效的项目清单分页参数');
  return invoke<{ files: { path: string; bytes: number }[]; snapshot: string; offset: number; next_offset: number | null; total: number; scan_complete: boolean; skipped: number; note: string }>('list_project_files', { workspacePath, offset, limit, snapshot });
}

export interface FsResult<T> {
  success: boolean;
  data?: T;
  error?: string;
  search_summary?: ContentSearchSummary;
  changed?: boolean;
  text_identity?: TextFileIdentity;
}

export interface TextFileIdentity { encoding: string; bomBytes: number; guessed: boolean; roundtrip: boolean; rawSha256: string; sourceBytes: number; readSha256?: string }
export interface TextWriteOptions { encoding?: string; expectedSha256?: string }

/**
 * 读取文件内容
 */
export async function readFile(path: string, workspacePath?: string, executionMode?: NativeExecutionMode, encoding?: string): Promise<string> {
  return (await readFileIdentity(path,workspacePath,executionMode,encoding)).text;
}

export async function readFileIdentity(path: string, workspacePath?: string, executionMode?: NativeExecutionMode, encoding?: string) {
  encoding=fileEncoding(encoding);
  const result: FsResult<string> = await invoke('read_file', { path, workspacePath, ...(encoding===undefined?{}:{encoding}),
    ...(executionMode === undefined ? {} : { executionMode }) });
  if (!result.success || typeof result.data !== 'string') {
    throw new Error(result.error || 'Failed to read file');
  }
  const identity=result.text_identity;
  if (identity && (!FILE_ENCODINGS.some(value=>value===identity.encoding) || typeof identity.rawSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(identity.rawSha256)
    || identity.readSha256 !== undefined && (typeof identity.readSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(identity.readSha256))
    || !Number.isSafeInteger(identity.sourceBytes) || identity.sourceBytes<0 || identity.sourceBytes>2*1024*1024
    || ![0,2,3].includes(identity.bomBytes) || identity.bomBytes>identity.sourceBytes
    || typeof identity.guessed!=='boolean' || typeof identity.roundtrip!=='boolean')) throw new Error('文件编码身份回执无效');
  return { text:result.data, ...(result.text_identity?{text_identity:result.text_identity}:{}) };
}

/**
 * 写入文件内容
 */
export async function writeFile(path: string, content: string, workspacePath?: string): Promise<void> {
  await writeFileReport(path, content, workspacePath);
}

export async function writeFileReport(path: string, content: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode, options: TextWriteOptions = {}): Promise<boolean | undefined> {
  const result: FsResult<void> = await invokeNativeOperation('write_file', { path, content, workspacePath, executionMode, ...options }, signal);
  if (!result.success) throw new Error(result.error || 'Failed to write file');
  return typeof result.changed === 'boolean' ? result.changed : undefined;
}

/**
 * 列出目录内容
 */
export async function listDir(path: string, workspacePath?: string, executionMode?: NativeExecutionMode): Promise<FileInfo[]> {
  const result: FsResult<FileInfo[]> = await invoke('list_dir', { path, workspacePath, executionMode });
  if (!result.success || !result.data) {
    throw new Error(result.error || 'Failed to list directory');
  }
  return result.data;
}

/**
 * 删除文件
 */
export async function deleteFile(path: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<void> {
  const result: FsResult<void> = await invokeNativeOperation('delete_file', { path, workspacePath, executionMode }, signal);
  if (!result.success) {
    throw new Error(result.error || 'Failed to delete file');
  }
}

/** 空目录专用入口，后端复核为空才删除；不递归，不隐式删除文件。 */
export async function removeEmptyDir(path: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<void> {
  const result: FsResult<void> = await invokeNativeOperation('remove_empty_dir', { path, workspacePath, executionMode }, signal);
  if (!result.success) throw new Error(result.error || '空目录未删除');
}

/**
 * 创建目录
 */
export async function createDir(path: string, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<void> {
  const result: FsResult<void> = await invokeNativeOperation('create_dir', { path, workspacePath, executionMode }, signal);
  if (!result.success) {
    throw new Error(result.error || 'Failed to create directory');
  }
}

/**
 * 检查路径是否存在
 */
export async function pathExists(path: string, workspacePath?: string, executionMode?: NativeExecutionMode): Promise<boolean> {
  const result: FsResult<boolean> = await invoke('path_exists', { path, workspacePath, executionMode });
  if (!result.success || result.data === undefined) {
    throw new Error(result.error || 'Failed to check path existence');
  }
  return result.data;
}

/**
 * 获取当前工作目录
 */
export async function getCwd(workspacePath?: string): Promise<string> {
  const result: FsResult<string> = await invoke('get_cwd', { workspacePath });
  if (!result.success || !result.data) {
    throw new Error(result.error || 'Failed to get current directory');
  }
  return result.data;
}

export interface BinaryWriteReport {
  path: string;
  bytes: number;
  sha256: string;
  fingerprint: string;
  changed?: boolean;
}

export async function writeBinaryFile(path: string, contentBase64: string, workspacePath?: string, createOnly?: boolean, signal?: AbortSignal, executionMode?: NativeExecutionMode): Promise<BinaryWriteReport> {
  const result: FsResult<BinaryWriteReport> = await invokeNativeOperation('write_binary_file', { path, contentBase64, workspacePath, executionMode, ...(createOnly === undefined ? {} : { createOnly }) }, signal);
  if (!result.success || !result.data) throw new Error(result.error || '二进制写入失败');
  return result.data;
}

export interface GeneratedVideoWriteReport {
  path: string;
  mime: string;
  bytes: number;
  sha256: string;
}

export async function writeGeneratedVideo(path: string, contentBase64: string, workspacePath: string): Promise<GeneratedVideoWriteReport> {
  return invoke<GeneratedVideoWriteReport>('write_generated_video', { path, contentBase64, workspacePath });
}

export interface ContentMatch {
  path: string;
  line: number;
  text: string;
  omitted_chars?: number;
  encoding?: string;
  encoding_guessed?: boolean;
}

export interface ContentSearchSummary {
  total_matches: number;
  omitted_matches: number;
  scanned_files: number;
  skipped_oversized: number;
  skipped_non_text: number;
  decoded_non_utf8?: number;
  guessed_encoding?: number;
  skipped_unreadable: number;
  skipped_outside_workspace: number;
  skipped_over_budget: number;
  walk_errors: number;
  bytes_read: number;
  note: string;
}

export async function searchContentReport(pattern: string, path = '.', maxResults = 100, workspacePath?: string, executionMode?: NativeExecutionMode) {
  const result: FsResult<ContentMatch[]> = await invoke('search_content', { pattern, path, maxResults, workspacePath, executionMode });
  if (!result.success || !result.data) throw new Error(result.error || '内容搜索失败');
  return { items: result.data, summary: result.search_summary ?? null,
    note: result.search_summary?.note ?? '当前旧运行时未提供省略统计，不能据此认定结果完整。' };
}

export async function searchContent(pattern: string, path = '.', maxResults = 100, workspacePath?: string): Promise<ContentMatch[]> {
  return (await searchContentReport(pattern, path, maxResults, workspacePath)).items;
}

export async function replaceText(path: string, oldText: string, newText: string, replaceAll = false, workspacePath?: string): Promise<number> {
  return (await replaceTextReport(path, oldText, newText, replaceAll, workspacePath)).count;
}

export async function replaceTextReport(path: string, oldText: string, newText: string, replaceAll = false, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode, options: TextWriteOptions = {}) {
  const result: FsResult<number> = await invokeNativeOperation('replace_text', { path, oldText, newText, replaceAll, workspacePath, executionMode, ...options }, signal);
  if (!result.success || result.data === undefined) throw new Error(result.error || '精确替换失败');
  return { count: result.data, changed: typeof result.changed === 'boolean' ? result.changed : undefined };
}
