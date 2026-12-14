import type { PlanBlock, PlanCheck, PlanStep } from '../data/types';

type Contract = Pick<PlanStep, 'acceptance' | 'paths' | 'checks' | 'dependsOn'>;
export function validPlanPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    !/[\\:*?"<>|\x00-\x1f]/.test(value) && !value.startsWith('/') &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
export function parseStepContracts(steps: unknown[]): Contract[] {
  return steps.map(item => {
    if (typeof item === 'string') return {};
    if (!item || typeof item !== 'object') throw new Error('无效步骤');
    const raw = item as Record<string, unknown>;
    const result: Contract = {};
    if (raw.acceptance !== undefined) {
      if (typeof raw.acceptance !== 'string' || !raw.acceptance.trim() || raw.acceptance.length > 4000) throw new Error('无效验收条件');
      result.acceptance = raw.acceptance.trim();
    }
    if (raw.paths !== undefined) {
      if (!Array.isArray(raw.paths) || raw.paths.length > 100 || !raw.paths.every(validPlanPath)) throw new Error('步骤路径必须是安全的工作区相对路径');
      result.paths = [...new Set(raw.paths as string[])];
    }
    if (raw.dependsOn !== undefined) {
      if (!Array.isArray(raw.dependsOn) || raw.dependsOn.length > steps.length || !raw.dependsOn.every(id => /^\d+$/.test(String(id)) && Number(id) < steps.length)) throw new Error('依赖必须是有效的零起始步骤索引');
      result.dependsOn = [...new Set(raw.dependsOn.map(String))];
    }
    if (raw.checks !== undefined) {
      if (!Array.isArray(raw.checks) || !raw.checks.length || raw.checks.length > 20) throw new Error('无效验收列表');
      result.checks = raw.checks.map((check): PlanCheck => {
        if (!check || typeof check !== 'object') throw new Error('无效验收');
        if (check.kind === 'command') {
          if (typeof check.cmd !== 'string' || !check.cmd.trim() || check.cmd.length > 512 || !Array.isArray(check.args) || !check.args.every((arg: unknown) => typeof arg === 'string' && arg.length <= 4000)) throw new Error('无效验收命令');
          return { kind: 'command', cmd: check.cmd, args: check.args };
        }
        if (!['file_exists', 'file_absent', 'file_contains'].includes(check.kind) || !validPlanPath(check.path) || !result.paths?.includes(check.path)) throw new Error('验收路径不属于步骤范围');
        if (check.kind === 'file_contains') {
          if (typeof check.text !== 'string' || !check.text.length || check.text.length > 16000) throw new Error('文件验收文本不能为空或过长');
          return { kind: check.kind, path: check.path, text: check.text };
        }
        return { kind: check.kind, path: check.path };
      });
    }
    return result;
  });
}
export function validatePlanGraph(plan: PlanBlock): string[] {
  const errors: string[] = [];
  const byId = new Map(plan.steps.map(step => [step.id, step]));
  if (!plan.steps.length || byId.size !== plan.steps.length || plan.steps.some(step => !step.id)) errors.push('步骤身份为空或重复');
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) { errors.push('步骤依赖存在循环'); return; }
    if (visited.has(id)) return;
    const step = byId.get(id);
    if (!step) { errors.push(`依赖 ${id} 不存在`); return; }
    visiting.add(id);
    for (const dependency of step.dependsOn || []) visit(dependency);
    visiting.delete(id); visited.add(id);
  };
  for (const step of plan.steps) visit(step.id);
  return [...new Set(errors)];
}
