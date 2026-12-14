import type { ExecMode } from '../data/types';

export const EXECUTION_LABELS: Record<ExecMode, { name: string; desc: string }> = {
  plan: { name: '先给我看方案', desc: '先只读调研；同意方案后执行，改动默认逐次确认。' },
  autoedit: { name: '边做边问我', desc: '自动读取；文件改动、命令与Git写入先确认。' },
  fullauto: { name: '放手去做', desc: '命令使用当前账号权限自动执行；文件工具遵循设置范围，禁止规则与预算仍有效。' },
};
