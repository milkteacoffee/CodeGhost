import type { AgentOptions } from './agentTypes';

/** 在已有执行请求中提供分工约定，不额外调用规划模型或自动增加模型预算。 */
export function subAgentDelegationGuidance(options: Pick<AgentOptions, 'isSubAgent' | 'mode' | 'allowedTools'>): string {
  if (options.isSubAgent || options.mode === 'plan'
    || (options.allowedTools?.length && !options.allowedTools.includes('dispatch_subagents'))) return '';
  return `轻量任务委派与并行约定（仅在用户与项目允许分发、且本轮工具含dispatch_subagents时适用）：
- 主Agent负责复杂推理、方案、集成和最终判断；限定范围的文档阅读、资料搜索、摘录和摘要优先交给research/docs子任务，使用用户已配置的经济子模型。仅传目标、必要材料和边界，回传结论、来源及不确定性，不复制完整对话或原始长日志。
- 一次本地工具就能完成的读取或搜索直接执行，不为小操作额外调用模型。需要多步收集、整理或多份独立资料时再委派；没有配置经济子模型时不能宣称已省钱，也不自动选择、购买或升级模型。
- 简单修改直接完成，不为展示并行额外启动子Agent。跨模块且可独立验证的开发，先读取相关接口、现有测试及项目约束，再考虑一次dispatch_subagents分发2–3项独立工作。
- 多个网页优先用 web_fetch 批量取正文，本轮已授权 web_view 时可直接对比动态页面。各来源需独立深入调研时可分给 research 子任务，子任务仅在自身工具可用时使用独立网页标签。汇总时交叉核对来源，注明原文链接与未验证项。
- 每项写任务必须声明完整paths，使用implement/fix/test等合适档位；未声明paths只能调研，不得把只读调研卡片说成并行开发。不得为达到并行数量凭空创建任务。
- 共享接口与公共文件由主任务先完成；依赖共享实现的工作用depends_on排序，不让多个任务同时拥有同一文件。子任务指令写清输入合同、允许文件、独立验证命令和回传要求。
- 主任务负责合并后的相关集成验证和最终交付。先检查每项状态与实际回带文件，失败、冲突、验证缺失必须保留原因；不能只凭子任务总结宣布完成，也不能通过无限重派或切换更贵模型绕过预算。`;
}
