import type { PlanBlock } from '../data/types';

/** 未结束的计划停止运行时只收束状态，不推断工具是否产生了副作用。 */
export function interruptPlan(plan: PlanBlock, note: string): PlanBlock {
  if (plan.status === 'done' || plan.status === 'rejected' || plan.status === 'interrupted') return plan;
  return {
    ...plan,
    status: 'interrupted',
    note,
    attempts: plan.attempts?.map(attempt => attempt.status === 'running' || attempt.status === 'pending' ? { ...attempt, status: 'interrupted', reason: note } : attempt),
    steps: plan.steps.map(step => step.s === 'doing' ? { ...step, s: 'todo' } : step),
  };
}
