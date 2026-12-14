import type { AgentOptions, AgentRunResult } from './agent';
import { needsApproval } from './agentTypes';
import { callShape, EMPTY_POLICY, evaluatePolicy, explainDecision } from './permissionPolicy';
import { prepareToolCommand, executeTool, describeTool, type ToolCall, type ToolCommandPlan, type ToolResult } from './tools';
import { commandApproval as describeCommandApproval } from './commandBoundary';
import { discardCommand } from './terminal';
import { mandatoryApprovalReason } from './agentCommandPolicy';
import { shellOperationApprovalReason } from './shellOperationRecovery';
import { discoverProjectChecks } from './verification';
import { createVerificationState } from './verificationState';
import { inspectVerificationResult } from './commandVerificationEvidence';
import { beginRunAccess, revokeRunAccess } from './runAccess';
import { readWorkspaceCodeVersion, verificationVersionStatus } from './workspaceVersion';
import { getStopUnconfirmed, getStopFailureContext, getStopFollowupFailures, markStopUnconfirmed, addStopFollowupFailure } from './executionFailure';

/** 候选通过不能继承给集成工作区；必须在当前父版本重新执行检查。 */
export async function verifyIntegratedCandidate(result: AgentRunResult, options: AgentOptions): Promise<AgentRunResult> {
  if (!result.mutated) return result;
  const before = await readWorkspaceCodeVersion(options.workspacePath || '').catch(() => undefined);
  if (!before) return { ...result, verification: { status: 'not-run', diagnosticPreview: ['集成版本缺少可信指纹，保留候选并等待核对'] } };
  const verified = await verifyIsolatedCandidate({ ...result, verification: undefined }, { ...options,
    subAgentVerificationAllowed: true, allowedTools: options.allowedTools?.filter(name => name !== 'exec_command') ?? [] });
  const after = await readWorkspaceCodeVersion(options.workspacePath || '').catch(() => undefined);
  if (verificationVersionStatus(before, after) !== 'valid') return { ...verified,
    verification: { ...verified.verification, status: 'not-run', diagnosticPreview: ['集成检查期间版本变化，结果不能复用'] } };
  if (verified.verification?.status === 'passed') {
    const scope = { runId: options.runId || '', paths: [...(options.subAgentPaths || [])], basis: 'declared-subtask' as const, recordedAt: new Date().toISOString() };
    verified.verification = { ...verified.verification, codeVersion: after, evidenceScope: scope,
      checks: verified.verification.checks?.map(check => ({ ...check, codeVersion: after, evidenceScope: scope })) };
  }
  return verified;
}

export async function verifyIsolatedCandidate(result: AgentRunResult, options: AgentOptions): Promise<AgentRunResult> {
  if (!result.mutated || !options.subAgentVerificationAllowed || options.allowedTools?.includes('exec_command')
    || result.verification?.status === 'passed' || result.verification?.status === 'failed'
    || result.stalled || result.budgetExhausted || result.rejectedCalls || result.planIncomplete) return result;
  const checks = await discoverProjectChecks(options.subAgentPaths, options.workspacePath);
  if (!checks.length || checks.length > 4) return { ...result, verification: { status: 'not-run' } };
  const state = createVerificationState(options.workspacePath);
  state.invalidate(0);
  for (const check of checks) {
    options.signal?.throwIfAborted();
    const call: ToolCall = { name: 'exec_command', arguments: { cmd: check.cmd, args: check.args, verification: true, timeout_secs: 60 } };
    const verdict = evaluatePolicy(options.permissionPolicy || EMPTY_POLICY, callShape(call.name, call.arguments));
    if (verdict.decision === 'deny') throw new Error(explainDecision(verdict, callShape(call.name, call.arguments)));
    if (mandatoryApprovalReason(call) || shellOperationApprovalReason(call, options.workspacePath)) throw new Error('危险命令不能作为候选验收执行');
    const grant = await beginRunAccess({ ...options, projectRootPath: options.workspacePath,
      accessScope: 'project', computerAllowed: false, computerTarget: undefined });
    let revokeError: unknown;
    let revocation: Promise<void> | undefined;
    const revoke = () => {
      if (grant) revocation ??= revokeRunAccess(grant).catch(error => { revokeError = error; });
    };
    options.signal?.addEventListener('abort', revoke, { once: true });
    let outcome: ToolResult | undefined;
    let executionFailed = false;
    let executionFailure: unknown;
    let commandApproval: ToolCommandPlan | undefined;
    let rejected = false;
    try {
      options.signal?.throwIfAborted();
      const context = { workspacePath: options.workspacePath, sessionId: options.sessionId,
        executionMode: grant ? { grant } : options.mode || 'autoedit' as const, signal: options.signal };
      commandApproval = await prepareToolCommand(call, context);
      options.signal?.throwIfAborted();
      if (verdict.bucket === 'ask' || needsApproval(call.name, options.mode || 'autoedit')) {
        const decision = await options.onApprovalRequest?.({ tool: call, ...describeCommandApproval(commandApproval.intent, `隔离候选验证：${describeTool(call)}`), highRisk: true });
        rejected = decision !== 'approve' && decision !== 'approve-all';
      }
      options.signal?.throwIfAborted();
      if (!rejected) {
        options.onToolStart?.(call);
        outcome = await executeTool(call, { ...context, commandApproval });
      }
    } catch (error) {
      executionFailed = true; executionFailure = error;
    } finally {
      options.signal?.removeEventListener('abort', revoke);
      revoke();
      await revocation;
      if (commandApproval) await discardCommand(commandApproval.intent);
    }
    const stopped = getStopUnconfirmed(executionFailure) ? executionFailure : outcome?.stopFailure
      ? markStopUnconfirmed(new Error(outcome.error || '验证命令停止未确认'), outcome.stopFailure, outcome.stopContext, outcome.stopFollowupFailures) : undefined;
    if (stopped instanceof Error) {
      const error = revokeError ? markStopUnconfirmed(new Error('隔离验证停止未确认且授权撤销失败', { cause: new AggregateError([stopped, revokeError]) }),
        getStopUnconfirmed(stopped)!, getStopFailureContext(stopped), getStopFollowupFailures(stopped)) : stopped;
      if (outcome) {
        result.toolCalls++;
        try { options.onToolCall?.(call, outcome); } catch (observerError) { addStopFollowupFailure(error, 'tool_observer', observerError); }
      }
      throw error;
    }
    if (revokeError) throw new Error('隔离验证停止授权撤销未确认', {
      cause: executionFailed ? new AggregateError([executionFailure, revokeError]) : revokeError,
    });
    if (executionFailed) throw executionFailure;
    if (rejected) return { ...result, rejectedCalls: result.rejectedCalls + 1 };
    if (!outcome) throw new Error('隔离验证未返回执行结果');
    result.toolCalls++;
    const evidence = inspectVerificationResult(outcome);
    if (evidence.observation.status !== 'unchanged') state.invalidate(0, evidence.observation.diagnostic);
    if (evidence.passed) result.successfulToolCalls = (result.successfulToolCalls ?? 0) + 1;
    result.verification = evidence.check ? state.observe(call, evidence.check, 0).verification : state.requireExecution(0);
    outcome.verification = { status: result.verification.status, diagnosticPreview: result.verification.diagnosticPreview };
    options.onToolCall?.(call, outcome);
    if (!evidence.passed) break;
  }
  return result;
}
