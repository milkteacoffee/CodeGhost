import type { VerificationRecord } from '../data/types';
import { needsWorkspaceDelivery, type WorkspaceDelivery } from './taskDelivery';
import { longDevelopmentPauseText, type LongDevelopmentResult } from './longDevelopment';

/** 任务运行结果中与完成判定有关的最小字段。 */
export interface TaskOutcomeInput {
  stalled?: boolean;
  planIncomplete?: boolean;
  planningFailed?: boolean;
  budgetExhausted?: boolean;
  longDevelopment?: LongDevelopmentResult;
  /** 最终总结请求失败的原因；非空说明本轮没有模型总结，不能算完成。 */
  summaryFailure?: string;
  editIncomplete?: boolean;
  commandIncomplete?: boolean;
  commandExecutionPending?: boolean;
  commandApprovalPending?: boolean;
  operationOutcomeUnknown?: boolean;
  commandWarnings?: number;
  planRejected?: boolean;
  rejectedCalls: number;
  verification?: Pick<VerificationRecord, 'status' | 'failureKind'>;
  delivery?: WorkspaceDelivery;
}

export type TaskInterruption = 'execution-limit' | 'long-development' | 'stalled' | 'command-failed' | 'edit-failed' | 'steps-incomplete' | 'summary-failed';

export function taskInterruption(result: TaskOutcomeInput & { planApproved?: boolean }): TaskInterruption | undefined {
  if (result.planningFailed || result.planRejected || result.rejectedCalls > 0) return undefined;
  if (result.summaryFailure) return 'summary-failed';
  if (result.planApproved) return undefined;
  if (result.stalled) return 'stalled';
  if (result.budgetExhausted) return 'execution-limit';
  if (result.verification?.status === 'failed') return undefined;
  if (result.editIncomplete) return 'edit-failed';
  if (result.longDevelopment?.pause) return 'long-development';
  if (result.planIncomplete) return 'steps-incomplete';
  return undefined;
}

export function taskInterruptionText(value: unknown): string | undefined {
  switch (value) {
    case 'execution-limit': return '本轮执行次数已用完，任务还未完成。请先查看已有变更和执行记录，再决定是否继续。';
    case 'long-development': return '持续开发尚未达到目标，已保留本轮执行记录和文件改动。';
    case 'stalled': return '同一工具连续失败，本轮已停止。需要先检查原因并调整处理方式，任务还未完成。';
    case 'command-failed': return '本次存在指令执行失败，原始记录仍保留；不等同于整个任务失败，请按需检查执行详情。';
    case 'edit-failed': return '仍有文件修改失败没有解决，任务还未完成。请先核对当前文件和失败记录。';
    case 'steps-incomplete': return '仍有步骤或子任务需要处理，任务还未完成。已有文件和检查结果仍保留，可以查看执行记录后继续原任务。';
    case 'summary-failed': return '最终说明未生成，任务还未完成。已有执行记录、文件和检查结果仍保留；可以准备下一轮要求补充说明，不会自动重跑原任务。';
    default: return undefined;
  }
}

/** 界面与完成 Hook 共用的任务结果判断；生成总结不等于完成。 */
export function taskOutcome(result: TaskOutcomeInput) {
  const deliveryMissing = needsWorkspaceDelivery(result.delivery);
  const deliveryUnverified = result.delivery?.required === true && !deliveryMissing && result.verification?.status !== 'passed';
  const reason = result.planningFailed ? '未生成可执行计划，任务待继续'
    : result.stalled ? '相同工具调用连续失败，任务待继续'
    // 总结失败排在预算之前：预算标记同样会被置位，用它当原因会掩盖真正的失败点。
    : result.summaryFailure ? `最终总结未生成：${result.summaryFailure}`
    : result.budgetExhausted ? '执行预算耗尽，任务待继续'
    : result.planRejected || result.rejectedCalls > 0 ? '用户拒绝计划或工具，任务未完成'
    : result.verification?.status === 'failed' ? '项目验证失败'
    : result.operationOutcomeUnknown ? '存在结果未知的操作，任务待核对'
    : result.commandApprovalPending ? '命令未启动，需要重新确认执行条件'
    : result.commandExecutionPending ? '执行环境尚未恢复，任务待继续'
    : result.editIncomplete ? '文件编辑失败尚未恢复，任务未完成'
    : deliveryMissing ? '尚无满足当前要求的文件变更，项目尚未交付'
    : result.verification?.status === 'not-run' || deliveryUnverified ? '改动尚未验证'
    : result.longDevelopment?.pause ? longDevelopmentPauseText(result.longDevelopment)
    : result.planIncomplete ? '计划仍有未完成步骤' : '';
  const incomplete = Boolean(reason);
  const label = result.planningFailed ? '计划未生成' : result.summaryFailure ? '总结未生成'
    : result.planRejected ? '已取消'
    : result.verification?.status === 'failed' ? '验证失败'
    : result.operationOutcomeUnknown ? '结果待核对'
    : result.commandApprovalPending ? '命令待确认'
    : result.commandExecutionPending || result.verification?.failureKind === 'environment' ? '执行待恢复'
    : result.editIncomplete ? '编辑失败'
    : deliveryMissing ? '尚未交付'
    : result.verification?.status === 'not-run' || deliveryUnverified ? '待验证'
    : incomplete ? '待继续' : '已完成';
  return { incomplete, reason, label };
}

/**
 * 生成会话顶部状态的唯一投影。
 * 验证结果来自工具执行，不从模型总结文本反推，避免“声称完成”覆盖真实失败。
 */
export function projectTaskCompletion(
  result: TaskOutcomeInput,
  toolCalls: number,
  verification?: VerificationRecord,
): {
  status: 'done' | 'pending' | 'err';
  badge: [string, string];
  meta: string;
  lastVerification?: VerificationRecord;
} {
  const effectiveVerification = verification ?? result.verification;
  const outcome = taskOutcome({ ...result, verification: effectiveVerification });
  const failed = result.planningFailed || result.summaryFailure || result.editIncomplete;
  const status = outcome.incomplete ? failed ? 'err' : 'pending' : 'done';
  const commandWarning = !failed && (result.operationOutcomeUnknown || result.commandIncomplete || result.commandExecutionPending || result.commandWarnings
    || effectiveVerification?.status === 'failed');
  // 回复结束不证明模型正文里的提交、推送或测试声明；只有独立验证可显示完成。
  const evidenceLabel = !outcome.incomplete && effectiveVerification?.status !== 'passed'
    ? toolCalls > 0 ? '执行结束' : '已回复' : outcome.label;
  const label = commandWarning && !result.operationOutcomeUnknown && !result.commandApprovalPending && !(result.longDevelopment?.pause && outcome.incomplete)
    ? outcome.incomplete ? '执行结束 · 存在警告' : `${evidenceLabel} · 指令警告` : evidenceLabel;
  const verificationMeta = needsWorkspaceDelivery(result.delivery) && result.delivery?.revision && effectiveVerification?.status === 'passed'
    ? ' · 原文件验证通过，本次修改尚未交付' : formatVerificationMeta(effectiveVerification);
  return {
    status,
    badge: [commandWarning ? 'warning' : status, label],
    meta: `${label}${result.delivery?.changedPaths.length ? ` · ${result.delivery.changedPaths.length} 项文件变更` : ''} · ${toolCalls} 次工具调用${verificationMeta}`,
    lastVerification: effectiveVerification ? cloneVerification(effectiveVerification) : undefined,
  };
}

/** 将独立验证证据压缩成会话列表可读的摘要。 */
export function formatVerificationMeta(verification?: VerificationRecord): string {
  if (!verification) return '';
  if (verification.status === 'passed') {
    return ` · 验证通过${(verification.attempts || 0) > 1 ? `（${verification.attempts} 次）` : ''}`;
  }
  if (verification.status === 'failed') {
    const detail = verification.testFailureCount
      ? `（${verification.testFailureCount} 个失败测试`
      : verification.diagnosticCount
        ? `（${verification.diagnosticCount} 个诊断`
        : '（';
    return ` · 验证失败${detail}${verification.attempts ? ` · ${verification.attempts} 次尝试` : ''}）`;
  }
  return ' · 未验证';
}

/** 跨 reducer/持久化边界复制证据，避免调用方后续修改数组污染会话记录。 */
export function cloneVerification(verification: VerificationRecord): VerificationRecord {
  return {
    ...verification,
    args: verification.args ? [...verification.args] : undefined,
    checks: verification.checks?.map(check => cloneVerification(check)),
    failedTests: verification.failedTests ? [...verification.failedTests] : undefined,
    diagnosticPreview: verification.diagnosticPreview ? [...verification.diagnosticPreview] : undefined,
  };
}
