import { getAgentSettings } from './agentSettings';
import { findCompleteSemanticReferences, languageServerForPath } from './lsp';
import { validPlanPath } from './planContracts';
import { refactorOperation, RefactorCompletedCancellationError, type BatchReport, type RefactorContext } from './refactor';
import type { ToolCall, ToolResult } from './tools';

export interface BatchPlan {
  id: string;
  label: string;
  changes: Array<{ path: string; content: string | null; contentBase64?: string; expectedHash: string }>;
}

export interface RenamePreview {
  id: string;
  files: string[];
  confidence: 'semantic' | 'syntactic' | 'textual';
  locations: Array<{ relative_path: string; line: number; column: number }>;
  note: string;
}

export function runBatch(plan: BatchPlan, context: RefactorContext): Promise<BatchReport> {
  return refactorOperation({ operation: 'execute_batch', plan }, context);
}

function renameRequest(args: Record<string, unknown>) {
  if (typeof args.old_name !== 'string' || typeof args.new_name !== 'string') throw new Error('重命名需要新旧标识符');
  if (args.include_comments !== undefined && typeof args.include_comments !== 'boolean') throw new Error('include_comments必须是布尔值');
  return { old_name: args.old_name, new_name: args.new_name, include_comments: args.include_comments === true };
}

export async function previewRename(args: Record<string, unknown>, context: RefactorContext): Promise<RenamePreview> {
  const request = renameRequest(args);
  const path = typeof args.path === 'string' ? args.path : '';
  const server = path ? languageServerForPath(getAgentSettings().languageServers, path) : undefined;
  if (server && Number.isInteger(args.line) && Number.isInteger(args.column)) {
    const locations = await findCompleteSemanticReferences(server, { path, line: Number(args.line), column: Number(args.column),
      workspacePath: context.workspacePath, includeDeclaration: true });
    return refactorOperation({ operation: 'rename_preview', request: { ...request,
      semantic_locations: locations.map(({ relative_path, line, column }) => ({ relative_path, line, column })) } }, context);
  }
  return refactorOperation({ operation: 'rename_preview', request: { ...request,
    fallback_reason: server ? '缺少精确行列，使用本地引用回退；请按confidence核对语法或纯文本匹配范围'
      : '未配置匹配的LSP，使用本地引用回退；请按confidence核对语法或纯文本匹配范围' } }, context);
}

export async function renameTargets(call: ToolCall, context: RefactorContext): Promise<string[]> {
  if (call.name !== 'rename_symbol' || call.arguments.dry_run === true) return [];
  if (typeof call.arguments.preview_id !== 'string' || !call.arguments.preview_id.trim()) {
    throw new Error('必须先dry_run，再传入返回的preview_id；禁止直接重命名');
  }
  return refactorOperation({ operation: 'rename_targets', preview_id: call.arguments.preview_id }, context);
}

export function assertSubAgentWriteScope(call: ToolCall, targets: string[], paths?: string[]): void {
  if (!paths) return;
  if (call.name === 'remove_empty_dir') throw new Error('子任务仅授权声明文件，不能删除目录');
  if (call.name === 'create_dir') {
    const path = call.arguments.path;
    if (!validPlanPath(path) || !paths.some(target => target.startsWith(`${path}/`))) throw new Error('创建目录超出子任务声明路径');
    return;
  }
  if (targets.some(path => !validPlanPath(path) || !paths.includes(path))) throw new Error('写入超出子任务声明文件范围');
}

export async function executeBatchTool(call: ToolCall, context: RefactorContext): Promise<ToolResult> {
  try { return await executeBatchToolObserved(call, context); }
  catch (error) {
    if (error instanceof RefactorCompletedCancellationError && error.result && typeof error.result === 'object'
      && 'status' in error.result && 'changed' in error.result) {
      return { success: false, result: error.result, error: error.message };
    }
    throw error;
  }
}

async function executeBatchToolObserved(call: ToolCall, context: RefactorContext): Promise<ToolResult> {
  if (call.name === 'rename_symbol' && call.arguments.dry_run === true) {
    return { success: true, result: await previewRename(call.arguments, context) };
  }
  let report: BatchReport;
  if (call.name === 'batch_replace') {
    report = await refactorOperation({ operation: 'batch_replace', edits: call.arguments.edits, label: call.arguments.label }, context);
  } else {
    await renameTargets(call, context);
    report = await refactorOperation({ operation: 'apply_rename', request: renameRequest(call.arguments),
      preview_id: call.arguments.preview_id, allow_syntactic: call.arguments.allow_syntactic === true,
      allow_textual: call.arguments.allow_textual === true }, context);
  }
  return { success: report.status === 'committed', result: report, error: report.error };
}
