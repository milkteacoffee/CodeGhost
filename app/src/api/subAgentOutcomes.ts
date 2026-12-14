import type { SubAgentTask } from './subAgents';
import { taskOutcome } from './taskOutcome';
import { subAgentRecovery } from './subAgentRecovery';
import { isReadOnlyCall, type ToolCall, type ToolResult } from './tools';

/** 调度依赖与父任务汇总共用证据门禁；缺失计数的旧结果需重新核查。 */
export function subAgentCompletionError(result: SubAgentTask['result']): string | undefined {
  if (!result) return '子任务缺少执行结果';
  const outcome = taskOutcome(result);
  if (outcome.incomplete) return outcome.reason;
  // 主任务可保留普通命令警告；依赖任务不能把未恢复的命令失败当作可靠输入。
  if (result.commandIncomplete) return '子任务仍有未恢复的命令执行失败';
  if (!(result.toolCalls > 0) || !((result.successfulToolCalls ?? 0) > 0)) return '子任务缺少成功的工具执行证据';
  if (result.mutated && result.verification?.status !== 'passed') return '文件改动缺少通过的验证证据';
  return undefined;
}

export function createSubAgentOutcomes(seed: string[] = []) {
  const unresolved = new Set<string>(seed);
  const candidates = new Map<string, { key: string; task: SubAgentTask; after: number }>();
  const evidence = new Map<string, { sequence: number; tool: string }>();
  let sequence = 0;
  return {
    observe(tasks: readonly SubAgentTask[]) {
      for (const task of tasks) {
        const key = JSON.stringify([task.id, task.instruction, task.agentProfileId || '',
          [...task.paths || []].sort(), [...task.dependsOn || []].sort(), task.workspacePath]);
        const reliable = task.status === 'completed' && !subAgentCompletionError(task.result);
        if (reliable) { unresolved.delete(key); candidates.delete(task.id); }
        else {
          unresolved.add(key);
          if (subAgentRecovery(task).action === 'parent-read-only') candidates.set(task.id, { key, task: structuredClone(task), after: sequence });
          else candidates.delete(task.id);
        }
      }
    },
    observeParent(call: ToolCall, result: ToolResult, id: string) {
      sequence++;
      if (id && call.name !== 'complete_subagent_recovery' && call.name !== 'dispatch_subagents'
        && isReadOnlyCall(call) && result.success && result.result?.success !== false
        && !result.cache?.hit && !result.result?.incomplete && !result.result?.cancelled) {
        evidence.set(id, { sequence, tool: call.name });
      }
    },
    recover(taskId: unknown, ids: unknown, summary: unknown): ToolResult {
      const candidate = typeof taskId === 'string' ? candidates.get(taskId) : undefined;
      if (!candidate || !unresolved.has(candidate.key)) return { success: false, error: '没有可由主任务接手的只读失败；写任务、停止、预算和授权失败不能据此完成' };
      if (!Array.isArray(ids) || !ids.length || ids.length > 8 || new Set(ids).size !== ids.length
        || ids.some(id => typeof id !== 'string' || !evidence.has(id) || evidence.get(id)!.sequence <= candidate.after)
        || typeof summary !== 'string' || !summary.trim() || summary.length > 2000) {
        return { success: false, error: '接手完成必须附本批失败之后主任务成功读取的evidence_call_ids和有界结论；旧结果或缓存不能充当新核验' };
      }
      unresolved.delete(candidate.key); candidates.delete(taskId as string);
      return { success: true, changed: false, result: { taskId, recoveredBy: 'parent', summary,
        recoveryIdentity: candidate.key,
        originalStatus: candidate.task.status, originalError: candidate.task.error,
        originalUsage: candidate.task.result?.usage, evidence: ids.map(id => ({ callId: id, tool: evidence.get(id)!.tool })),
        note: '原失败和用量保留，主任务只读接手已记录；此回执不证明文件写入或整体验收。' } };
    },
    acceptRecovery(result: ToolResult) {
      const identity = result.success && result.result?.recoveredBy === 'parent' && result.result?.recoveryIdentity;
      if (typeof identity === 'string' && Array.isArray(result.result?.evidence) && result.result.evidence.length) unresolved.delete(identity);
    },
    snapshot: () => [...unresolved],
    incomplete: () => unresolved.size > 0,
  };
}
