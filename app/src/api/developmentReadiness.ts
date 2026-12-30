import type { ExecMode } from '../data/types';

export const PLAN_MODE_HINT = '当前为「先出计划」。先只读调研，同意方案后执行，默认逐次确认改动。';
export const READ_ONLY_AGENT_HINT = '当前 Agent 为只读档位；需要开发时，请切换到具有写入权限的 Agent。';
export const MISSING_WORKSPACE_HINT = '未选择项目文件夹，请先选择后再执行开发任务';

export interface DevelopmentReadinessInput {
  workspacePath?: string;
  mode: ExecMode;
  registeredTools: string[];
  /** 传入真正用于本轮请求的工具集合，不能把目录数量当成可用数量。 */
  effectiveTools: string[];
  isReadOnlyTool: (name: string) => boolean;
  filteredBy?: string;
  providerConfigured: boolean;
  model?: string;
  protocol?: string;
  pendingCount?: number;
}

/** 仅投影本地状态，不探活、不读取凭据、不产生模型费用。 */
export function checkDevelopmentReadiness(input: DevelopmentReadinessInput) {
  const tools = [...new Set(input.effectiveTools)];
  const writeTools = tools.filter(name => !input.isReadOnlyTool(name)).length;
  const configured = input.providerConfigured && Boolean(input.model?.trim());
  return {
    workspace: { ok: Boolean(input.workspacePath?.trim()), hint: input.workspacePath?.trim()
      ? '已选择项目文件夹；目录可用性与授权仍在发送时校验。' : MISSING_WORKSPACE_HINT },
    execMode: { mode: input.mode, writesAllowed: input.mode !== 'plan', hint: input.mode === 'plan'
      ? PLAN_MODE_HINT : input.mode === 'fullauto' ? '本机命令可访问项目外文件，文件工具沿用设置范围。不自动提权，显式规则、预算和停止仍有效。' : '自动读取所选目录；文件改动、命令与Git写操作先确认，沙箱按设置生效。' },
    tools: { registered: new Set(input.registeredTools).size, available: tools.length, writeTools,
      filteredBy: input.filteredBy, hint: writeTools ? '工具白名单允许写入类操作，参数级权限仍在执行时校验。'
        : tools.length ? READ_ONLY_AGENT_HINT : '当前没有可用工具，请检查 Agent 的工具白名单。' },
    provider: { configured, model: input.model, protocol: input.protocol, toolCallSupport: 'unknown' as const,
      hint: configured ? '标准工具调用支持情况未知，需真实请求验证；本次自检不发起付费请求。' : '请先在模型中心配置供应商凭据并选择模型。' },
    approval: { policy: input.mode === 'fullauto' ? '放手去做按授权执行，显式须确认和禁止规则仍有效。许愿沿用当前授权方式。' : '按执行模式与权限策略审批。许愿沿用当前授权方式。',
      pendingCount: input.pendingCount },
  };
}
