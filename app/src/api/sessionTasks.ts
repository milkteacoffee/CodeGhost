import type { Message, PlanBlock, Session } from '../data/types';
import { validPlanPath, validatePlanGraph } from './planContracts';

/** 同一会话再次被选择时，要求对话区重新定位到最新一条内容。 */
export const SESSION_SCROLL_TO_LATEST_EVENT = 'codeghost:scroll-to-latest';

export type SessionTaskStatus = 'running' | 'pending' | 'completed' | 'cancelled';

export interface SessionTask {
  id: string;
  messageIndex: number;
  title: string;
  status: SessionTaskStatus;
  statusText: string;
  completedSteps: number;
  totalSteps: number;
  time: string;
}

const PLAN_STATUS: Record<PlanBlock['status'], Pick<SessionTask, 'status' | 'statusText'>> = {
  drafting: { status: 'running', statusText: '调研中' },
  pending: { status: 'pending', statusText: '待确认' },
  approved: { status: 'running', statusText: '执行中' },
  rejected: { status: 'cancelled', statusText: '已取消' },
  interrupted: { status: 'pending', statusText: '已中断，待检查' },
  done: { status: 'completed', statusText: '已完成' },
};

function taskFromMessage(message: Message, messageIndex: number): SessionTask | null {
  if (message.t === 'plan' && message.plan) {
    const plan = message.plan;
    const state = PLAN_STATUS[plan.status];
    return {
      id: plan.planId || message.id || `plan-${messageIndex}`,
      messageIndex,
      title: plan.summary.trim() || '执行计划',
      ...state,
      completedSteps: plan.steps.filter(step => step.s === 'done').length,
      totalSteps: plan.steps.length,
      time: message.time || '',
    };
  }

  if (message.t !== 'steps' || !message.steps?.length) return null;
  const completedSteps = message.steps.filter(step => step.s === 'done').length;
  const running = message.steps.some(step => step.s === 'doing');
  const completed = completedSteps === message.steps.length;
  return {
    id: `steps-${messageIndex}`,
    messageIndex,
    title: message.intro?.trim() || '执行步骤',
    status: running ? 'running' : completed ? 'completed' : 'pending',
    statusText: running ? '执行中' : completed ? '已完成' : '待处理',
    completedSteps,
    totalSteps: message.steps.length,
    time: message.time || '',
  };
}

/** 任务页只投影当前会话内的计划，不把其它会话或普通工具记录重复展示为任务。 */
export function collectSessionTasks(session: Session | undefined, query = ''): SessionTask[] {
  if (!session) return [];
  const normalizedQuery = query.trim().toLocaleLowerCase();
  return session.messages
    .map(taskFromMessage)
    .filter((task): task is SessionTask => Boolean(task))
    .slice(-1)
    .filter(task => !normalizedQuery || `${task.title}\n${task.statusText}`.toLocaleLowerCase().includes(normalizedQuery))
    .reverse();
}

export function inspectFailedTaskRetry(plan: PlanBlock, sessionId: string, workspace: string): { allowed: boolean; stepIds: string[]; reasons: string[] } {
  const reasons: string[] = [];
  if (!plan.planId || !plan.attemptId || !plan.runId || !plan.sessionId) reasons.push('旧计划缺少稳定任务或尝试身份');
  if (plan.sessionId !== sessionId) reasons.push('原会话身份不匹配');
  if (!workspace || workspace !== plan.workspace) reasons.push('原工作区已变化或失效');
  if (plan.status === 'approved' || plan.status === 'pending') reasons.push('当前任务仍在执行或等待审批');
  const failed = plan.steps.filter(step => step.failureReason && step.s !== 'done');
  const ids = new Set(failed.map(step => step.id));
  for (const step of failed) {
    if (!step.evidenceRefs?.some(ref => ref.status === 'failed' && ref.attemptId === plan.attemptId)) reasons.push(`步骤 ${step.id} 缺少本次失败证据`);
    if (!step.acceptance) reasons.push(`步骤 ${step.id} 缺少验收条件`);
    for (const dependency of step.dependsOn || []) {
      const target = plan.steps.find(item => item.id === dependency);
      if (!target) reasons.push(`依赖 ${dependency} 不存在`);
      else if (target.s !== 'done') ids.add(dependency);
    }
  }
  if (!failed.length) reasons.push('没有具备失败记录的分项；未验收不等于执行失败');
  if ((plan.attempts?.length || 0) >= 3) reasons.push('已达到三次尝试上限');
  reasons.push(...validatePlanGraph(plan));
  if (plan.status !== 'interrupted') reasons.push('仅允许重试已中断任务');
  const attempt = plan.attempts?.find(item => item.attemptId === plan.attemptId);
  if (!attempt || attempt.runId !== plan.runId || attempt.status !== 'interrupted') reasons.push('原尝试记录缺失或尚未结束');
  if (!plan.safety?.baseline.workspaceIdentity || !plan.safety.current.workspaceIdentity || plan.safety.baseline.workspaceIdentity !== plan.safety.current.workspaceIdentity) reasons.push('缺少一致的原目录身份与文件前像快照');
  if (plan.safety?.blockedReason) reasons.push(plan.safety.blockedReason);
  const visit = (id: string) => {
    const step = plan.steps.find(item => item.id === id);
    for (const dependency of step?.dependsOn || []) {
      const target = plan.steps.find(item => item.id === dependency);
      if (target && target.s !== 'done' && !ids.has(dependency)) { ids.add(dependency); visit(dependency); }
    }
  };
  for (const id of [...ids]) visit(id);
  const completedPaths = new Set(plan.steps.filter(step => step.s === 'done').flatMap(step => step.paths || []));
  for (const step of plan.steps.filter(step => ids.has(step.id))) {
    if (!step.acceptance || !step.paths?.length || !step.paths.every(validPlanPath) || !step.checks?.length) reasons.push(`步骤 ${step.id} 缺少有效范围或独立验收`);
    if (step.checks?.some(check => check.kind === 'command' || !step.paths?.includes(check.path))) reasons.push(`步骤 ${step.id} 包含未隔离命令或范围外验收`);
    for (const path of step.paths || []) {
      if (completedPaths.has(path)) reasons.push(`路径 ${path} 与已完成步骤重叠，需重新规划而非局部重试`);
      for (const snapshot of [plan.safety?.baseline, plan.safety?.current]) {
        const matches = snapshot?.files.filter(file => file.path === path);
        if (matches?.length !== 1 || !/^(missing|sha256:[a-f0-9]{64})$/.test(matches[0].fingerprint)) reasons.push(`路径 ${path} 缺少有效前像或现状证据`);
      }
    }
  }
  return { allowed: reasons.length === 0, stepIds: plan.steps.filter(step => ids.has(step.id)).map(step => step.id), reasons: [...new Set(reasons)] };
}

export function sessionMessageDomId(messageIndex: number): string {
  return `session-message-${messageIndex}`;
}
