import type { ExecMode } from '../data/types';

export const EXECUTION_LABELS: Record<ExecMode, { name: string; desc: string }> = {
  plan: { name: '先出计划', desc: '先只读调研，你同意方案后再逐项审批改动。' },
  autoedit: { name: '边问边审', desc: '自动读取，改文件、跑命令或写入 Git 前问你。' },
  fullauto: { name: '放手去做', desc: '模型选方案，自动执行和验证，你验收结果。' },
};

export const WISH_OPTION = { id: 'wish', name: '许愿模式', desc: '设目标、时间和 Token，自动打磨并复验。' };
