import { restoreCommandFileEvidence, type CommandFileEvidence } from './commandFileEvidence';
import type { CommandResult } from './terminal';
import type { ToolResult } from './tools';
import type { VerificationCheck } from '../data/types';
import { commandEnvironmentUnavailable } from './commandOutcome';
import { restoreWorkspaceCodeVersion } from './workspaceVersion';

export interface CommandObservation {
  status: 'unchanged' | 'changed' | 'unavailable';
  changes?: CommandFileEvidence;
  diagnostic?: string;
}

export function inspectCommandObservation(value: unknown): CommandObservation {
  if (value === undefined || value === null) {
    return { status: 'unavailable', diagnostic: '缺少工作区变化观察，无法确认检查结果对应当前文件；请先核对宿主观察能力，再重新执行验证。' };
  }
  const changes = restoreCommandFileEvidence(value);
  // 完整差异仍是交付证据。零差异时，依赖或运行环境变化也必须撤销通过。
  if ((value as Record<string,unknown>).verification_invalidated === true && !(changes?.complete && changes.total > 0)) return {status:'unavailable',changes,
    diagnostic:`检查期间发现文件或依赖活动、运行环境变化；内容已回到原值也不能保留有效通过，请重新验证。${changes?.reason ? `扫描原因：${changes.reason}` : ''}`};
  const reason = (value as Record<string, unknown>).reason;
  if (!changes || (reason !== undefined && typeof reason !== 'string') || (changes.complete && Boolean(reason))) {
    return { status: 'unavailable', diagnostic: '工作区变化观察格式无效或相互矛盾，不能作为零变化证据；请先核对宿主回执，再重新执行验证。' };
  }
  if (!changes.complete) {
    return { status: 'unavailable', changes, diagnostic: `工作区变化观察不完整${changes.reason ? `（${changes.reason}）` : ''}，无法确认检查结果对应当前文件；请先解决观察范围或资源限制，再重新执行验证。` };
  }
  if (changes.total > 0) {
    return { status: 'changed', changes, diagnostic: '工作区变化观察确认命令期间文件发生变化，检查结果不能验证变化后的文件；需要重新执行检查。' };
  }
  return { status: 'unchanged', changes };
}

export function inspectVerificationResult(result: ToolResult, recorded?: Pick<VerificationCheck, 'status'>): {
  observation: CommandObservation;
  passed: boolean;
  check?: VerificationCheck;
} {
  const command = result.result as CommandResult | undefined;
  const observation = inspectCommandObservation(command?.workspace_changes);
  if (commandEnvironmentUnavailable(result)) return { observation, passed: false, check: {
    status: 'not-run', failureKind: 'environment', exitCode: command?.exit_code ?? null,
    diagnosticPreview: ['验证命令尚未启动，需先恢复执行环境；这不代表项目测试失败。', (result.error || '').slice(0, 2000)],
  } };
  if (!command || command.cancelled || command.outcome_unknown || result.outcomeUnknown || command.exit_code == null) return { observation, passed: false };
  const passed = result.success && command.success === true && command.exit_code === 0;
  const pendingAcceptance = recorded?.status === 'not-run' && command.success === true
    && command.exit_code === 0 && observation.status !== 'unchanged';
  const diagnosticPreview = command.diagnostics?.length
    ? command.diagnostics.slice(0, 5).map(item =>
      `${item.file || '未知文件'}${item.line ? `:${item.line}` : ''} ${item.message || '检查失败'}`)
    : result.error ? [result.error.slice(0, 2000)] : [];
  // Node may report only a stack location in structured diagnostics. Keep the failure class without copying raw stderr.
  if (!passed && typeof command.stderr === 'string' && /^AssertionError(?: \[ERR_ASSERTION\])?:/m.test(command.stderr)
    && !diagnosticPreview.some(line => line.includes('AssertionError'))) {
    diagnosticPreview.unshift('AssertionError：断言未通过，请检查预期值与实际结果。');
    diagnosticPreview.length = Math.min(5, diagnosticPreview.length);
  }
  if ((passed || pendingAcceptance) && observation.diagnostic && !diagnosticPreview.includes(observation.diagnostic)) {
    diagnosticPreview.unshift(observation.diagnostic);
  }
  return { observation, passed: passed && observation.status === 'unchanged', check: {
    codeVersion: observation.status === 'unchanged' ? restoreWorkspaceCodeVersion((command.workspace_changes as unknown as Record<string, unknown>)?.code_version) : undefined,
    status: passed || pendingAcceptance ? observation.status === 'unchanged' ? 'passed' : 'not-run' : 'failed',
    exitCode: command.exit_code,
    diagnosticCount: command.diagnostics?.length ?? 0,
    testFailureCount: command.test_failures?.length ?? 0,
    failedTests: command.test_failures?.map(item => item.testName || '').filter(Boolean).slice(0, 5),
    diagnosticPreview,
  } };
}
