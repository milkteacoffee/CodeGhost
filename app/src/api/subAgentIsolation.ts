import type { AgentOptions, AgentRunResult } from './agent';
import { refactorOperation, RefactorCompletedCancellationError, type Isolation, type IsolationResult } from './refactor';
import { taskOutcome } from './taskOutcome';
import { verifyIntegratedCandidate, verifyIsolatedCandidate } from './subAgentVerification';
import { runIndependentReview, type ReviewOptions } from './reviewAgent';
import { acquireWorktreeIntegration } from './worktreeIntegrationLock';
import { addCacheUsage } from './tokenUsage';
import { watchSubAgentBudget } from './subAgentExecutionBudget';
import { getStopUnconfirmed, getStopFailureContext, getStopFollowupFailures, markStopUnconfirmed, type StopIsolationRecovery } from './executionFailure';

export class SubAgentIsolationError extends Error {
  readonly result?: AgentRunResult;
  readonly isolationRecovery?: StopIsolationRecovery;
  readonly stopFailureInherited: boolean;
  constructor(message: string, result?: AgentRunResult, recovery?: StopIsolationRecovery, inherited = false) {
    super(message); this.result = result; this.stopFailureInherited = inherited;
    if (recovery) this.isolationRecovery = { ...recovery };
  }
}
export class SubAgentConflict extends SubAgentIsolationError {}

export async function runWriteSubAgentIsolated(instruction: string, options: AgentOptions,
  executor: (instruction: string, options: AgentOptions) => Promise<AgentRunResult>): Promise<AgentRunResult> {
  if (!options.workspacePath || !options.subAgentPaths?.length || options.readOnlySubAgent) {
    throw new Error('隔离写子任务缺少工作区/声明路径或父任务只读');
  }
  const workspacePath = options.workspacePath;
  options.signal?.throwIfAborted();
  options.onSubAgentStage?.('isolating');
  const isolation = await refactorOperation<Isolation>({ operation: 'begin_isolation',
    task_id: options.runId || crypto.randomUUID(), paths: options.subAgentPaths, branch_mode: !!options.subAgentExecutionBudget }, { workspacePath });
  let finished = false;
  let executionResult: AgentRunResult | undefined;
  let budget: Awaited<ReturnType<typeof watchSubAgentBudget>> | undefined;
  let releaseIntegration: (() => void) | undefined;
  let parentMutated = false;
  let integrationCommitted = false;
  let integrationAttempted = false;
  let reviewedDigest: string | undefined;
  const readMaterial = async () => {
    const material = await refactorOperation<NonNullable<ReviewOptions['material']> & { candidateDigest: string }>(
      { operation: 'review_isolated_candidate', id: isolation.id }, { workspacePath, signal: options.signal });
    if (!material || !Array.isArray(material.files) || !/^[a-f0-9]{64}$/.test(material.candidateDigest)) throw new Error('候选缺少完整写集或原生审查摘要');
    reviewedDigest = material.candidateDigest;
    return material;
  };
  try {
    if (options.subAgentExecutionBudget) {
      budget = await watchSubAgentBudget(options.subAgentExecutionBudget,
        () => refactorOperation<{ commits: number; elapsedMs: number }>({ operation: 'inspect_isolation', id: isolation.id }, { workspacePath, signal: options.signal }), options.signal);
      options = { ...options, signal: budget.signal };
    }
    options.signal?.throwIfAborted();
    const isolatedOptions = { ...options, workspacePath: isolation.path, projectRootPath: isolation.path,
      workspaceLease: undefined, isolatedSubAgent: true };
    options.onSubAgentStage?.('model');
    executionResult = await executor(instruction, isolatedOptions);
    if (options.subAgentExecutionBudget) {
      const material = await readMaterial();
      executionResult = { ...executionResult, mutated: executionResult.mutated || material.files.length > 0 };
    }
    await budget?.verify();
    // 批次停止未确认会成为兄弟任务的取消reason，验证/合并之前必须复查。
    options.signal?.throwIfAborted();
    options.onSubAgentStage?.('verifying');
    const result = await verifyIsolatedCandidate(executionResult, isolatedOptions);
    options.signal?.throwIfAborted();
    const verified = !result.mutated || result.verification?.status === 'passed';
    const commit = !taskOutcome(result).incomplete && verified;
    if (commit && result.mutated && options.subAgentExecutionBudget) {
      const material = await readMaterial();
      let reviewed: AgentRunResult | undefined;
      const review = await runIndependentReview(isolation.path, { material,
        parent: { ...isolatedOptions, subAgentDepth: Math.max(0, (isolatedOptions.subAgentDepth ?? 1) - 1) },
        executor: async (request, reviewOptions) => { reviewed = await executor(request, reviewOptions); return reviewed; } });
      if (reviewed) {
        result.usage.inputTokens += reviewed.usage.inputTokens; result.usage.outputTokens += reviewed.usage.outputTokens;
        addCacheUsage(result.usage, reviewed.usage);
        result.usage.estimated ||= reviewed.usage.estimated;
        result.usageByRoute.push(...reviewed.usageByRoute);
        result.toolCalls += reviewed.toolCalls; result.successfulToolCalls = (result.successfulToolCalls ?? 0) + (reviewed.successfulToolCalls ?? 0);
        if (reviewed.requestCosts && result.requestCosts) {
          for (const key of Object.keys(result.requestCosts) as Array<keyof NonNullable<AgentRunResult['requestCosts']>>) result.requestCosts[key] += reviewed.requestCosts[key];
        } else result.requestCosts ??= reviewed.requestCosts;
      }
      executionResult = result;
      if (review.report.incomplete || review.report.findings.some(finding => ['blocker', 'major'].includes(finding.severity))) {
        throw new SubAgentIsolationError('独立审查未通过，未回带候选：' + (review.report.incomplete || '存在阻断或严重问题'), result);
      }
    }
    await budget?.verify();
    if (!commit && options.subAgentExecutionBudget) throw new SubAgentIsolationError(taskOutcome(result).reason || '隔离候选未通过验证', result);
    await budget?.stopInspection();
    if (options.subAgentExecutionBudget) {
      releaseIntegration = await acquireWorktreeIntegration(workspacePath, options.signal);
      if (options.subAgentBudget?.integrationFailure) throw new Error(options.subAgentBudget.integrationFailure);
    }
    options.onSubAgentStage?.(commit ? 'merging' : 'cleanup');
    let outcome: IsolationResult;
    let cancellationFailure: RefactorCompletedCancellationError | undefined;
    try {
      outcome = await refactorOperation<IsolationResult>(options.subAgentExecutionBudget
        ? { operation: 'finish_isolated_candidate', id: isolation.id, maximum_commits: options.subAgentExecutionBudget.maximumCommits, expected_patch_digest: reviewedDigest } : { operation: 'finish_isolation', id: isolation.id, commit },
        { workspacePath, signal: commit ? options.signal : undefined, onProgress: options.onBatchProgress });
    } catch (error) {
      if (!(error instanceof RefactorCompletedCancellationError) || !error.result || typeof error.result !== 'object'
        || !('id' in error.result) || error.result.id !== isolation.id || !('cleaned' in error.result)) throw error;
      outcome = error.result as IsolationResult;
      cancellationFailure = error;
    }
    finished = outcome.cleaned;
    let returned: AgentRunResult = { ...result, mutated: !!outcome.batch && outcome.batch.status !== 'rolled_back' && Boolean(outcome.batch.changed.length || outcome.batch.conflicts.length),
      delivery: { required: result.delivery?.required ?? true,
        changedPaths: outcome.batch?.status === 'committed' ? [...outcome.batch.changed] : [] } };
    parentMutated = returned.mutated;
    executionResult = returned;
    if (cancellationFailure) throw new SubAgentIsolationError(cancellationFailure.message, returned);
    if (outcome.status === 'conflict') throw new SubAgentConflict(outcome.error || '子任务patch与父工作区冲突，未覆盖', returned,
      !outcome.cleaned ? { id: isolation.id, path: isolation.path, workspacePath, cleanup: 'deferred' } : undefined);
    if (outcome.status === 'integrated') {
      options.onSubAgentStage?.('verifying');
      returned = await verifyIntegratedCandidate(returned, { ...options, workspacePath, projectRootPath: workspacePath, workspaceLease: undefined });
      executionResult = returned;
      if (returned.mutated && returned.verification?.status !== 'passed') throw new SubAgentIsolationError('集成版本验证未通过，改动标记未验证并保留候选', returned);
      options.signal?.throwIfAborted();
      let completion: IsolationResult;
      try { integrationAttempted = true; completion = await refactorOperation<IsolationResult>({ operation: 'complete_isolation_integration', id: isolation.id }, { workspacePath, signal: options.signal }); }
      catch (error) {
        if (error instanceof RefactorCompletedCancellationError && (error.result as IsolationResult)?.cleaned) finished = true;
        throw error;
      }
      outcome = { ...outcome, ...completion, batch: outcome.batch };
      finished = completion.cleaned;
      if (completion.status === 'committed') {
        integrationCommitted = true;
        returned = await verifyIntegratedCandidate(returned, { ...options, workspacePath, projectRootPath: workspacePath, workspaceLease: undefined });
        executionResult = returned;
        if (returned.verification?.status !== 'passed') throw new SubAgentIsolationError('实际合并提交的复验未通过，回退自有引用并保留未验证文件', returned);
        let cleaned: IsolationResult;
        try { cleaned = await refactorOperation<IsolationResult>({ operation: 'cleanup_verified_integration', id: isolation.id }, { workspacePath, signal: options.signal }); }
        catch (error) {
          if (error instanceof RefactorCompletedCancellationError && (error.result as IsolationResult)?.cleaned) finished = true;
          throw error;
        }
        outcome = { ...outcome, ...cleaned, batch: outcome.batch }; finished = cleaned.cleaned;
      }
    }
    if (!outcome.cleaned) throw new SubAgentIsolationError(`子任务清理未完成，已登记供用户恢复：${outcome.error || isolation.id}`, returned,
      { id: isolation.id, path: isolation.path, workspacePath, cleanup: 'deferred' });
    if (!commit) throw new SubAgentIsolationError((taskOutcome(result).reason || '隔离改动缺少成功验证')
      + (outcome.patch ? `；候选补丁已归档，可用 read_subagent_candidate 读取：${isolation.id}；父工作区未改动` : '；父工作区未改动'), returned);
    if (outcome.status !== 'merged') throw new SubAgentIsolationError(outcome.error || '子任务patch未成功回带', returned);
    options.onSubAgentStage?.('complete');
    return { ...returned,
      text: `${result.text}\n\n隔离结果：${outcome.status}；Worktree已清理；${outcome.batch?.changed.length || 0}个文件回带。` };
  } catch (error) {
    await budget?.stopInspection();
    if (parentMutated && options.subAgentBudget) options.subAgentBudget.integrationFailure = '已有集成改动尚未完成验证或收尾；本批停止后续自动回带';
    const stopError = getStopUnconfirmed(error) ? error : options.signal?.reason;
    const failure = getStopUnconfirmed(stopError);
    if (failure && !finished) {
      // 进程可能仍使用该Worktree：不合并、不丢弃、不删除，保留原生隔离记录。
      const retained = new SubAgentIsolationError(error instanceof Error ? error.message : String(error),
        error instanceof SubAgentIsolationError ? error.result : executionResult,
        { id: isolation.id, path: isolation.path, workspacePath, cleanup: 'deferred' },
        !getStopUnconfirmed(error) || error === options.signal?.reason);
      throw markStopUnconfirmed(retained, failure, getStopFailureContext(stopError), getStopFollowupFailures(stopError));
    }
    if ((integrationAttempted || integrationCommitted) && !finished) {
      try { await refactorOperation({ operation: 'rollback_isolation_integration', id: isolation.id }, { workspacePath }); }
      catch (rollbackError) {
        const retained = new SubAgentIsolationError('自有合并引用未能确认回退；原文件、分支和工作树均保留，请先核对当前分支', executionResult,
          { id: isolation.id, path: isolation.path, workspacePath, cleanup: 'deferred' });
        const rollbackStop = getStopUnconfirmed(rollbackError);
        if (rollbackStop) throw markStopUnconfirmed(retained, rollbackStop, getStopFailureContext(rollbackError), getStopFollowupFailures(rollbackError));
        throw retained;
      }
    }
    if (!finished) {
      if (options.subAgentExecutionBudget) {
        let reason = parentMutated ? '集成改动尚未完成确认，候选和工作树已保留' : '候选和工作树已保留，父工作区未覆盖';
        try { await refactorOperation({ operation: 'retain_isolation', id: isolation.id }, { workspacePath }); }
        catch { reason = '候选保留登记未完成，工作树未清理，请先核对恢复记录'; }
        throw new SubAgentIsolationError((error instanceof Error ? error.message : String(error)) + '；' + reason,
          executionResult ? { ...executionResult, mutated: parentMutated, delivery: { required: executionResult.delivery?.required ?? true, changedPaths: parentMutated ? executionResult.delivery?.changedPaths ?? [] : [] } } : undefined,
          { id: isolation.id, path: isolation.path, workspacePath, cleanup: 'deferred' });
      }
      try {
        options.onSubAgentStage?.('cleanup');
        const discarded = await refactorOperation<IsolationResult>({ operation: 'finish_isolation', id: isolation.id, commit: false }, { workspacePath });
        if (!discarded.cleaned) throw new Error(discarded.error || isolation.id);
        if (executionResult) executionResult = { ...executionResult, mutated: false,
          delivery: { required: executionResult.delivery?.required ?? true, changedPaths: [] } };
      } catch (cleanupError) {
        throw new SubAgentIsolationError(`${String(error)}；隔离清理失败，保留恢复记录：${String(cleanupError)}`,
          error instanceof SubAgentIsolationError ? error.result : executionResult);
      }
    }
    if (executionResult && !(error instanceof SubAgentIsolationError)) {
      throw new SubAgentIsolationError(error instanceof Error ? error.message : String(error), executionResult);
    }
    throw error;
  } finally {
    await budget?.finish();
    releaseIntegration?.();
  }
}
