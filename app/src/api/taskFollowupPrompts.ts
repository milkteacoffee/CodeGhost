export const VERIFICATION_CONTINUE_PROMPT = '请继续处理上一轮的项目检查失败记录，先检查当前文件再修复，完成后重新检查，并告诉我还存在哪些问题。';
export const PREVIEW_CONTINUE_PROMPT = '请继续处理上一轮网页成果，先检查当前项目、运行环境和已启动的服务，能复用时不重复启动；否则按现有审批流程启动仅本机可访问的网页预览，确认服务就绪后提供实际地址。无法启动时说明原因和下一步，不擅自安装依赖。';
export const VERIFICATION_CHECK_PROMPT = '请继续检查上一轮的项目成果，先查看当前文件和已有检查记录，按现有审批流程执行适合该项目的检查，文件未变化时不重复修改。缺少环境或无法检查时说明原因和下一步，不擅自安装依赖，不把文件写入或模型说明当作检查通过。';
export const DELIVERY_CONTINUE_PROMPT = '请继续完成上一轮尚未交付的项目任务，先查看当前文件、执行记录和未完成原因，按原任务要求及现有审批流程补齐项目文件并检查。已有文件先核对，不重复覆盖；遇到审批拒绝、预算不足、缺少环境或其他阻碍时说明原因和下一步，不绕过限制或擅自安装依赖，不把聊天中的代码或完成说明当作文件交付。';
export const TASK_CONTINUE_PROMPT = '请继续完成上一轮未完成的原任务，先查看当前项目文件、执行记录和未解决的问题，保留原交付与检查证据，按现有审批和用量限制处理；同一操作连续失败时先查明原因并调整，不盲目重复。已有成果不重复覆盖，原命令或文件修改失败须有真实恢复记录，不能只凭完成说明结束。遇到审批拒绝、预算不足或缺少环境时说明原因和下一步，不绕过限制、不擅自提高预算或安装依赖。';
export const SUMMARY_CONTINUE_PROMPT = '请继续补充上一轮未生成的最终说明，只依据已有执行记录、成果路径和检查证据，说明实际完成了什么、还缺什么以及成果在哪里。只补充说明，不为此调用工具、重复执行任务或修改文件；不能确认的内容请直说，不把说明当作文件交付或验证通过，原失败仍需真实恢复。保留原任务和现有审批、用量限制，不自动重试或提高预算。';
export const SCRIPT_CONTINUE_PROMPT = '请继续处理上一轮已交付的脚本，先查看原成果路径、当前文件、执行记录和检查结果，确认它能否独立运行、所需环境、依赖、输入和副作用，不猜测入口或运行参数。确认运行方式后按现有审批与用量限制运行脚本，告知实际结果；涉及改名、移动、覆盖或删除文件时，先说明影响范围，优先在项目内使用测试副本或预演，不直接操作个人文件。文件未变化时不重复修改，已有检查失败仍须真实复查，不能把找到环境、启动成功或完成说明当作验证通过。缺少环境、依赖、审批或输入时说明原因和下一步，不擅自安装依赖或绕过限制。';

const originalTaskPrompts = new Set([VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT,
  DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT]);

export function isOriginalTaskFollowup(request: string): boolean {
  const text = request.trim();
  return originalTaskPrompts.has(text)
    || /^(?:请\s*)?(?:继续|接着)(?:完成|处理|修复)?(?:上一轮|上轮|原来|原|上述|这些|这些未完成的)(?:任务|项目|要求|问题)(?:[。！!]|$)$/.test(text);
}
