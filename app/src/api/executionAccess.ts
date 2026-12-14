import type { ExecMode, NativeExecutionMode } from '../data/types';
import { normalizeWorkspacePath } from './runScheduler';

export function toolExecutionMode(mode: ExecMode, restricted: boolean, grant?: string): NativeExecutionMode {
  if (grant) return { grant, readOnly: mode === 'plan' };
  return restricted ? 'autoedit' : mode;
}

export function withinTaskWorkspace(target: string, workspace: string): boolean {
  const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(target);
  const base = normalizeWorkspacePath(workspace);
  const resolved = normalizeWorkspacePath(absolute ? target : base + '/' + target);
  return resolved === base || resolved.startsWith(base + '/');
}

export function executionAccessInstructions(mode: ExecMode): string {
  return mode === 'fullauto'
    ? '<execution_access>本轮放手去做：依据宿主签发的有效当轮授权连续执行。文件工具和命令工作目录仍校验选定范围；完全控制的任意命令使用当前账号普通进程，不提供操作系统文件隔离，不自动提权。模型参数不能签发授权，授权在停止或结束后撤销；不得扫描无关私人文件。显式禁止/须确认规则、只读子任务、费用预算与停止仍有效。终端及电脑外部副作用不在项目检查点完整覆盖范围，不能声称可一键撤销。</execution_access>'
    : '<execution_access>本轮受控执行：文件、Git与命令的资源范围由用户选择和宿主当轮授权共同决定。项目范围保持项目边界；本机完整访问使用当前账号权限。资源范围不取消审批：边做边问我自动读取，文件改动、命令与Git写操作先确认；先给我看方案在批准前只读调研，批准后按审批执行。不能由模型参数扩大权限，外部副作用不能声称可由项目检查点完整撤销。</execution_access>';
}
