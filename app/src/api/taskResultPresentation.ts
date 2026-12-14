import type { Message } from '../data/types';
import { summarizeArtifacts } from './artifacts';
import { taskNeedsDelivery, taskVerification, type TaskFollowupKind } from './taskCompletion';
import type { TaskInterruption } from './taskOutcome';
import { longDevelopmentPauseText } from './longDevelopment';

const interruptions: Record<TaskInterruption, string> = {
  'execution-limit': '执行次数已用完，任务未完成',
  'long-development': '持续开发尚未达到目标',
  stalled: '工具连续失败，任务已暂停',
  'command-failed': '命令失败尚未解决',
  'edit-failed': '文件修改失败尚未解决',
  'steps-incomplete': '仍有步骤未完成',
  'summary-failed': '最终说明未生成',
};

export function taskResultPresentation(message: Message) {
  const artifacts = message.artifacts ?? [];
  const allGenerated = artifacts.filter(artifact => artifact.generated);
  const generated = allGenerated.slice(0, 8);
  const featured = new Set(generated);
  const verification = taskVerification(message);
  const deliveryMissing = taskNeedsDelivery(message);
  const interruption = message.taskInterruption && message.taskInterruption !== 'command-failed'
    && Object.hasOwn(interruptions, message.taskInterruption) ? interruptions[message.taskInterruption] : undefined;
  const failed = artifacts.filter(artifact => artifact.status === 'failed' && !['verification', 'command'].includes(artifact.kind)).length;
  const commandWarnings = Math.max(message.commandWarnings ?? 0, message.taskInterruption === 'command-failed' ? 1 : 0,
    artifacts.filter(artifact => artifact.kind === 'command' && artifact.status === 'failed').length);
  const pending = artifacts.filter(artifact => artifact.status === 'pending' && artifact.kind !== 'verification').length;
  const verificationFailed = verification?.status === 'failed' || artifacts.some(artifact => artifact.kind === 'verification' && artifact.status === 'failed');
  const verificationPending = verification?.status === 'not-run' || artifacts.some(artifact => artifact.kind === 'verification' && artifact.status === 'pending');
  const durationWarning = message.longDevelopment?.pause ? longDevelopmentPauseText(message.longDevelopment) : undefined;
  const durationInText = durationWarning && message.text?.includes(durationWarning);
  const warnings = [message.taskInterruption === 'long-development' ? undefined : interruption,
    durationInText ? undefined : durationWarning || (message.taskInterruption === 'long-development' ? interruption : undefined),
    deliveryMissing ? '本次文件尚未交付' : '',
    verificationFailed ? '验证未通过（详见执行详情）' : verificationPending ? '尚未验证' : '',
    commandWarnings ? (interruption || durationWarning || deliveryMissing || verificationFailed || verificationPending || failed || pending
      ? `${commandWarnings} 次命令执行失败`
      : `${verification?.status === 'passed' ? '任务已完成' : '执行结束'} · 存在指令执行失败（${commandWarnings} 次）`) : '',
    failed ? `${failed} 项操作失败` : '', pending ? `${pending} 项操作未完成` : ''].filter(Boolean);
  const followup: TaskFollowupKind | undefined = interruption ? 'task-resume' : deliveryMissing ? 'delivery'
    : verification?.status === 'failed' ? 'verification' : verification?.status === 'not-run' ? 'verification-check' : undefined;
  const hasExecution = Boolean(artifacts.length || verification || deliveryMissing || interruption || commandWarnings || message.longDevelopment);
  return { generated, generatedTotal: allGenerated.length, detailArtifacts: artifacts.filter(artifact => !featured.has(artifact)),
    severity: message.taskInterruption === 'edit-failed' || message.taskInterruption === 'summary-failed'
      || artifacts.some(artifact => artifact.kind === 'change' && artifact.status === 'failed') ? 'error' : 'warning',
    warning: warnings.join(' · '), followup, hasExecution,
    hasDetails: hasExecution || Boolean(message.usage) || message.durationMs !== undefined,
    label: hasExecution ? '执行详情' : '用量详情', summary: artifacts.length ? summarizeArtifacts(artifacts) : '' };
}
