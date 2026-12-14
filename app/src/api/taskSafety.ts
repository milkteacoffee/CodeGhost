import { invoke } from '@tauri-apps/api/core';
import { invokeNativeOperation } from './nativeOperation';
import type { PlanBlock, PlanStep, TaskSnapshot } from '../data/types';
import type { ToolCall, ToolResult } from './tools';
import type { BinaryWriteReport } from './fs';
import { parseBatchReadFiles } from './batchFileRead';

export const RETRY_TOOL_BUDGET = 24;
export const RETRY_ROUND_BUDGET = 12;
const FILE_EDITS = new Set(['write_file', 'write_binary_file', 'replace_text', 'delete_file']);
const SCOPED_READS = new Set(['read_file', 'search_content']);

export function planPaths(plan: PlanBlock): string[] {
  return [...new Set(plan.steps.flatMap(step => step.paths || []))];
}

export async function captureTaskSnapshot(workspacePath: string, paths: string[]): Promise<TaskSnapshot> {
  if (!workspacePath.trim()) throw new Error('计划缺少原工作区，不能使用默认目录');
  return invoke('capture_task_snapshot', { workspacePath, paths });
}

export async function verifyTaskSnapshot(workspacePath: string, snapshot: TaskSnapshot): Promise<void> {
  if (!workspacePath.trim()) throw new Error('计划缺少原工作区，不能使用默认目录');
  await invoke('verify_task_snapshot', { workspacePath, snapshot });
}

export function retryToolAllowed(call: ToolCall, step: PlanStep | undefined): boolean {
  if (call.name === 'read_files') {
    try { return Boolean(step && step.s !== 'done' && parseBatchReadFiles(call.arguments).every(file => step.paths?.includes(file.path))); }
    catch { return false; }
  }
  if (!step || step.s === 'done' || !step.paths?.includes(call.arguments.path)) return false;
  return FILE_EDITS.has(call.name) || SCOPED_READS.has(call.name);
}

export function isGuardedEdit(call: ToolCall, step: PlanStep | undefined): boolean {
  return FILE_EDITS.has(call.name) && Boolean(step?.paths?.includes(call.arguments.path));
}

export async function guardedTaskEdit(workspacePath: string, snapshot: TaskSnapshot, step: PlanStep, call: ToolCall, signal?: AbortSignal): Promise<TaskSnapshot> {
  return invokeNativeOperation('guarded_task_edit', { workspacePath, snapshot, allowedPaths: step.paths || [], tool: call.name, arguments: call.arguments }, signal);
}

export function guardedFileChange(call: ToolCall, before: TaskSnapshot, after: TaskSnapshot): Pick<ToolResult, 'changed' | 'fileChange'> {
  const path = call.arguments.path;
  const original = before.files.find(file => file.path === path)?.fingerprint;
  const current = after.files.find(file => file.path === path)?.fingerprint;
  const valid = (value: string | undefined) => value === 'missing' || Boolean(value && /^sha256:[a-f0-9]{64}$/.test(value));
  if (!before.workspaceIdentity || before.workspaceIdentity !== after.workspaceIdentity || !valid(original) || !valid(current)) return {};
  return { changed: original !== current,
    ...(['write_file', 'write_binary_file'].includes(call.name) ? { fileChange: { path, existedBefore: original !== 'missing' } } : {}) };
}

export function guardedBinaryWriteReport(call: ToolCall, snapshot: TaskSnapshot): BinaryWriteReport {
  const encoded = call.arguments.content_base64 ?? call.arguments.contentBase64;
  const entry = snapshot.files.find(file => file.path === call.arguments.path);
  if (call.name !== 'write_binary_file' || typeof encoded !== 'string' || !entry || !/^sha256:[a-f0-9]{64}$/.test(entry.fingerprint)) {
    throw new Error('二进制受保护写入缺少原生指纹，不能确认产物');
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  return { path: entry.path, bytes: encoded.length / 4 * 3 - padding, sha256: entry.fingerprint.slice(7), fingerprint: entry.fingerprint };
}

export function createRetryAttempt(plan: PlanBlock, stepIds: string[], runId: string): PlanBlock {
  const next = structuredClone(plan);
  next.parentAttemptId = plan.attemptId;
  next.attemptId = crypto.randomUUID();
  next.runId = runId;
  next.status = 'pending';
  next.note = '只重试所列失败分项及必要依赖；已完成项不重放。';
  next.steps = next.steps.map(step => stepIds.includes(step.id)
    ? { ...step, s: 'todo', reportedStatus: undefined, evidence: undefined, failureReason: undefined }
    : step);
  next.attempts = [...(next.attempts || []), {
    attemptId: next.attemptId, parentAttemptId: next.parentAttemptId, runId, status: 'pending',
    stepIds, budget: RETRY_TOOL_BUDGET, toolCalls: 0, startedAt: new Date().toISOString(),
    baseline: structuredClone(plan.safety!.current),
  }];
  return next;
}
