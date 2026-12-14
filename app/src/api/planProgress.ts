import type { ToolDefinition } from './toolSchemas';
import type { PlanBlock } from '../data/types';

export const PLAN_PROGRESS_TOOL: ToolDefinition = {
  name: 'update_plan_step',
  description: '报告当前批准计划的步骤状态。完成说明是模型报告，不替代项目验证；不执行文件或命令操作。',
  inputSchema: { type: 'object', properties: {
    stepId: { type: 'string' }, runId: { type: 'string' }, planId: { type: 'string' }, attemptId: { type: 'string' }, status: { type: 'string', enum: ['doing', 'done'] },
    evidence: { type: 'string', description: '具体完成说明、工具结果或验证记录；done 时必填。' },
  }, required: ['stepId', 'status', 'runId', 'planId', 'attemptId'], additionalProperties: false },
};

export function createPlanProgress(input: number | PlanBlock, notify?: (plan: PlanBlock) => void, scope?: string[]) {
  const plan: PlanBlock = typeof input === 'number'
    ? { summary: '', status: 'approved', steps: Array.from({ length: input }, (_, i) => ({ id: `step-${i}`, text: '', s: 'todo' })) }
    : structuredClone(input);
  let active = -1;
  const publish = () => notify?.(structuredClone(plan));
  return {
    incomplete: () => !plan.steps.length || plan.steps.some(step => step.s !== 'done'),
    snapshot: () => structuredClone(plan),
    activeStep: () => active < 0 ? undefined : structuredClone(plan.steps[active]),
    recordAttemptCall() {
      const attempt = plan.attempts?.find(item => item.attemptId === plan.attemptId);
      if (attempt) attempt.toolCalls = (attempt.toolCalls || 0) + 1;
      publish();
    },
    setSafety(safety: NonNullable<PlanBlock['safety']>) { plan.safety = structuredClone(safety); publish(); },
    blockSafety(reason: string) { if (plan.safety) plan.safety.blockedReason = reason; publish(); },
    invalidateAffected(paths?: string[]) {
      const invalid = new Set(plan.steps.filter(step => !paths || step.paths?.some(path => paths.includes(path))).map(step => step.id));
      let changed = true;
      while (changed) {
        changed = false;
        for (const step of plan.steps) if (!invalid.has(step.id) && step.dependsOn?.some(id => invalid.has(id))) { invalid.add(step.id); changed = true; }
      }
      for (const step of plan.steps) if (invalid.has(step.id) && step.s === 'done') {
        step.s = 'todo'; step.reportedStatus = undefined; step.failureReason = '验收后相关文件或依赖发生变化，需要重新验收';
      }
      publish();
    },
    accept(stepId: string, passed: boolean, summary: string) {
      const step = plan.steps[active];
      if (!step || step.id !== stepId || plan.status !== 'approved' || !plan.attemptId || !step.acceptance || !step.checks?.length) throw new Error('验收不属于当前批准步骤');
      const dependenciesPassed = (step.dependsOn || []).every(id => plan.steps.some(item => item.id === id && item.s === 'done'));
      if (passed && step.reportedStatus === 'done' && dependenciesPassed) { step.s = 'done'; step.failureReason = undefined; }
      else { step.s = 'doing'; step.failureReason = summary || '验收未通过'; }
      publish();
    },
    observe(tool: string, success: boolean, summary: string, acceptancePassed = false) {
      if (active < 0) return;
      const step = plan.steps[active];
      const record = { id: crypto.randomUUID(), attemptId: plan.attemptId || 'unbound', tool, status: success ? 'passed' as const : 'failed' as const, summary: summary.slice(0, 2000) };
      step.evidenceRefs = [...(step.evidenceRefs || []), record].slice(-100);
      if (!success) { step.failureReason = summary || '工具执行失败'; step.s = 'doing'; }
      if (success && acceptancePassed && plan.attemptId && step.acceptance && step.reportedStatus === 'done') {
        step.s = 'done';
        step.failureReason = undefined;
      }
      publish();
    },
    update(args: Record<string, unknown>) {
      if (plan.status !== 'approved') throw new Error('计划尚未批准');
      if (!args.runId || !args.planId || !args.attemptId) throw new Error('缺少当前尝试身份');
      for (const key of ['runId', 'planId', 'attemptId'] as const) {
        if (!plan[key] || args[key] !== plan[key]) throw new Error(`${key} 不属于当前批准尝试`);
      }
      const index = plan.steps.findIndex(step => step.id === args.stepId);
      if (index < 0) throw new Error('步骤 ID 不属于当前批准计划');
      if (args.status !== 'doing' && args.status !== 'done') throw new Error('无效步骤状态');
      const evidence = typeof args.evidence === 'string' ? args.evidence.trim() : '';
      if (evidence.length > 4000) throw new Error('步骤说明不能超过 4000 字符');
      if (args.status === 'done' && !evidence) throw new Error('完成说明必须为 1 至 4000 字符');
      const step = plan.steps[index];
      if (scope && !scope.includes(step.id)) throw new Error('步骤不属于当前重试范围');
      if (scope && step.s === 'done') throw new Error('已完成步骤不允许重放');
      const pendingDependencies = (step.dependsOn || []).filter(id => !plan.steps.some(item => item.id === id && item.s === 'done'));
      if (pendingDependencies.length) throw new Error(`必要依赖尚未验收通过：${pendingDependencies.join('、')}。请先重新验收这些步骤，再继续 ${step.id}。`);
      step.reportedStatus = args.status;
      step.evidence = evidence;
      if (step.s !== 'done' || args.status === 'doing') step.s = 'doing';
      active = index;
      publish();
      return { index, status: step.s === 'done' ? 'done' as const : 'doing' as const, evidence, source: '模型报告，非独立验收' };
    },
  };
}
