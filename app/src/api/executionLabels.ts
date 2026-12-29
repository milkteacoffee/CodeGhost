import type { ExecMode } from '../data/types';

export const EXECUTION_LABELS: Record<ExecMode, { name: string; desc: string }> = {
  plan: { name: '仅预览', desc: '先只读调研；同意方案后执行，改动默认逐次确认。' },
  autoedit: { name: '智能审批', desc: '自动读取；文件改动、命令与Git写入先确认。' },
  fullauto: { name: '完全控制', desc: '模型自主选方案并执行，你验收结果。权限规则与预算仍有效。' },
};
