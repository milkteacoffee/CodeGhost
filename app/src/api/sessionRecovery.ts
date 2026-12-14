import type { Message, Session } from '../data/types';
import { restoreActivity } from './activityPersistence';
import { restoreDesktopStopRecord } from './desktopFailure';
import { staleProcessNotice, type RegisteredProcess } from './processRegistry';
import { needsWorkspaceDelivery } from './taskDelivery';
import { restoreActionPrompt } from './actionPrompt';

export const INTERRUPTED_RUN_NOTICE = '上次任务因应用关闭或异常退出而中断，CodeGhost 不会自动重放命令。你可以检查已保留的工具记录和工作区变更后重新发送任务。';

function recoverMessage(message: Message): Message {
  if (message.actionPrompt) return { ...message, actionPrompt: restoreActionPrompt(message.actionPrompt) };
  if (message.t === 'activity') return { ...message, live: false, activity: restoreActivity(message.activity) };
  if (message.t === 'steps' && message.steps?.some(step => step.s === 'doing')) {
    return { ...message, steps: message.steps.map(step => step.s === 'doing' ? { ...step, s: 'todo' } : step) };
  }
  if (message.t === 'tools' && message.live) return { ...message, live: false };
  if (message.t === 'plan' && message.plan && ['drafting', 'pending', 'approved'].includes(message.plan.status)) {
    return {
      ...message,
      plan: {
        ...message.plan,
        status: 'interrupted',
        attempts: message.plan.attempts?.map(attempt => attempt.status === 'running' || attempt.status === 'pending' ? { ...attempt, status: 'interrupted', reason: '应用退出，未重放操作' } : attempt),
        note: '应用退出，执行结果可能尚未记录。请检查工具记录和工作区变更；不会自动重放操作。',
        steps: message.plan.steps.map(step => step.s === 'doing' ? { ...step, s: 'todo' } : step),
      },
    };
  }
  return message;
}

/**
 * 启动时把无法继续的内存态任务收束为可审计状态。
 * 不自动重放工具，避免应用重启后重复写文件、运行命令或调用远端服务。
 * @param staleProcesses 上次应用运行遗留的托管进程记录；仅用于提示，不恢复控制权。
 */
function recoverCommandWarningSession(session: Session, messages: Message[]): Session {
  if (!['命令失败', '验证失败', '指令警告 · 待处理', '执行结束 · 存在警告', '已完成 · 指令警告'].includes(session.badge?.[1])) return session;
  const final = messages.findLast(message => ['text', 'agent'].includes(message.t));
  if (!final || messages.some(message => message.t === 'error' || message.taskInterruption === 'edit-failed'
    || message.taskInterruption === 'summary-failed'
    || message.artifacts?.some(artifact => artifact.kind === 'change' && artifact.status === 'failed'))) return session;
  const verification = final.verification ?? (session.lastVerification?.status === 'passed' ? undefined : session.lastVerification);
  const commandWarnings = Math.max(final.commandWarnings ?? 0,
    final.artifacts?.filter(artifact => artifact.kind === 'command' && artifact.status === 'failed').length ?? 0);
  if (!commandWarnings && final.taskInterruption !== 'command-failed' && verification?.status !== 'failed') return session;
  const continuation = session.continuationState;
  const incomplete = !final.text?.trim() || Boolean(final.taskInterruption && final.taskInterruption !== 'command-failed')
    || verification?.status === 'failed' || verification?.status === 'not-run' || needsWorkspaceDelivery(final.delivery)
    || Boolean(continuation?.edits?.length || continuation?.subAgents?.length || continuation?.dispatchFailures?.length
      || continuation?.unresolved?.length);
  const status = incomplete ? 'pending' : 'done';
  const label = incomplete ? '执行结束 · 存在警告' : verification?.status === 'passed' ? '已完成 · 指令警告' : '执行结束 · 指令警告';
  const meta = label + (commandWarnings ? ' · ' + commandWarnings + ' 次指令执行失败' : '')
    + (verification?.status === 'failed' ? ' · 验证未通过，请查看执行详情' : ' · 原执行记录保留');
  if (session.status === status && session.badge[0] === 'warning' && session.badge[1] === label && session.meta === meta) return session;
  return { ...session, status, badge: ['warning', label], meta };
}

export function recoverInterruptedSession(session: Session, staleProcesses?: readonly RegisteredProcess[]): Session {
  // 已落盘的停止失败不能在重启时被通用“已中断”覆盖；路径仅是历史事实。
  if (session.messages.some(message => message.stopRecord)) {
    session = { ...session, messages: session.messages.map(message => message.stopRecord
      ? { ...message, stopRecord: message.t === 'error' ? restoreDesktopStopRecord(message.stopRecord) : undefined } : message) };
  }
  const lastUser = session.messages.findLastIndex(message => message.t === 'user');
  const recordedStop = session.messages.slice(lastUser + 1).findLast(message => message.t === 'error' && message.stopRecord)?.stopRecord;
  const hasLiveTool = session.messages.some(message => message.t === 'tools' && (message.live || message.actionPrompt?.status === 'pending'));
  const hasLiveActivity = session.messages.some(message => message.t === 'activity' && message.activity && !message.activity.ended);
  const hasRunningSteps = session.messages.some(message => message.t === 'steps' && message.steps?.some(step => step.s === 'doing'));
  const hasActivePlan = session.messages.some(message => message.t === 'plan' && message.plan && ['drafting', 'pending', 'approved'].includes(message.plan.status));
  // 遗留进程独立于会话内存态：即使没有活动工具，也要让用户知道系统里可能还有上次启动的进程。
  const processNotice = staleProcesses?.length
    ? staleProcessNotice(staleProcesses.filter(item => item.workspacePath && session.workspacePath && item.workspacePath === session.workspacePath))
    : undefined;
  if (session.status !== 'run' && !hasLiveTool && !hasLiveActivity && !hasActivePlan && !hasRunningSteps) {
    session = recoverCommandWarningSession(session, session.messages.slice(lastUser + 1));
    if (session.status === 'err' && ['待验证', '待继续', '尚未交付', '已取消'].includes(session.badge?.[1])
      && session.lastVerification?.status !== 'failed'
      && !session.continuationState?.commands?.length && !session.continuationState?.edits?.length
      && !session.continuationState?.subAgents?.length && !session.continuationState?.unresolved?.length
      && !session.continuationState?.dispatchFailures?.length
      && session.continuationState?.verification?.status !== 'failed'
      && !session.messages.slice(lastUser + 1).some(message => message.t === 'error'
        || ['stalled', 'command-failed', 'edit-failed', 'summary-failed'].includes(message.taskInterruption || ''))) {
      session = { ...session, status: 'pending', badge: ['pending', session.badge[1]] };
    }
    return processNotice ? { ...session, messages: [...session.messages, { t: 'text', text: processNotice }] } : session;
  }

  return {
    ...session,
    status: 'err',
    attention: true,
    // 崩溃时间不可推断，不能把旧轮次的完成时间当作本轮终点。
    completedAt: undefined,
    badge: ['err', recordedStop ? '停止未确认' : '已中断'],
    meta: recordedStop ? '停止未确认，请核查进程与隔离恢复记录' : '上次运行意外中断，请检查工作区后重试',
    messages: [
      ...session.messages.map(recoverMessage),
      ...(!recordedStop ? [{ t: 'text' as const, text: INTERRUPTED_RUN_NOTICE }] : []),
      ...(processNotice ? [{ t: 'text' as const, text: processNotice }] : []),
    ],
  };
}
