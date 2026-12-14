import type { ToolCall, ToolResult } from './tools';
import { verificationIdentity } from './verificationIdentity';
import { restoreCommandFileEvidence } from './commandFileEvidence';

function unavailableCommandError(error: string): boolean {
  return /(?:无法启动命令|failed to (?:spawn|start)|spawn .+ ENOENT).*(?:os error 2|os error 3|ENOENT|no such file|not found|找不到)/is.test(error)
    || /不是内部或外部命令|is not recognized as an internal or external command|not recognized as (?:the name of )?(?:a cmdlet|a command)|无法将.+识别为.*(?:cmdlet|命令)/is.test(error)
    || /(?:^|\n)(?:[^\n]*: )?[^:\n]+: (?:command )?not found\s*$/i.test(error);
}

export function commandRecoveryBlocked(result: ToolResult): boolean {
  const error = result.error || '';
  return result.outcomeUnknown === true || result.result?.outcome_unknown === true || result.result?.cancelled === true
    || /取消|拒绝|未授权|权限|禁止|阻止|安全|denied|permission|not.allowed|blocked|cancelled|canceled|EACCES|EPERM/i.test(error)
    || !result.result && !unavailableCommandError(error) && /不存在|找不到|缺少|未安装|环境|not found/i.test(error);
}

export function commandEnvironmentUnavailable(result: ToolResult): boolean {
  return !result.success && !commandRecoveryBlocked(result) && !result.result?.diagnostics?.length
    && !result.result?.test_failures?.length && unavailableCommandError(result.error || '');
}

export function commandDidNotStart(result: ToolResult): boolean {
  if (result.commandNotStarted && !result.success && !result.outcomeUnknown && !result.stopFailure) return true;
  return !result.result && commandEnvironmentUnavailable(result)
    && /(?:无法启动命令|failed to (?:spawn|start)|spawn .+ ENOENT).*(?:os error [23]|ENOENT|no such file|not found|找不到)/is.test(result.error || '');
}

export function commandNoMatches(call: ToolCall, payload: ToolResult['result']): boolean {
  const program = String(call.arguments.cmd || '').replace(/\\/g, '/').split('/').at(-1)?.toLowerCase();
  const args = call.arguments.args;
  const changes = restoreCommandFileEvidence(payload?.workspace_changes);
  return call.name === 'exec_command' && call.arguments.verification !== true && ['rg', 'rg.exe'].includes(program || '')
    && Array.isArray(args) && args.every(arg => typeof arg === 'string' && !/^--pre(?:=|$)/.test(arg))
    && payload?.exit_code === 1 && payload.outcome_unknown !== true && payload.cancelled !== true && payload.truncated !== true
    && payload.output_truncated !== true && typeof payload.stderr === 'string' && !payload.stderr.trim()
    && !payload.diagnostics?.length && !payload.test_failures?.length
    && changes?.complete === true && changes.total === 0 && changes.paths.length === 0
    && (payload.workspace_changes.reason === undefined || payload.workspace_changes.reason === '');
}

export function commandSucceeded(call: ToolCall, result: ToolResult): boolean {
  const payload = result.result;
  return result.success && !result.outcomeUnknown && !payload?.outcome_unknown && (payload?.success === true && payload.exit_code === 0 && !payload.cancelled
    || commandNoMatches(call, payload));
}

export function commandRecoveryIdentity(call: ToolCall, workspace: string): string | undefined {
  if (call.name !== 'exec_command' || !/^(?:[a-z]:[\\/]|\\\\)/i.test(workspace)) return undefined;
  const cmd = typeof call.arguments.cmd === 'string' ? call.arguments.cmd.trim().toLowerCase() : '';
  if (!/^(?:npm|npx|pnpm|yarn)(?:\.cmd)?$/.test(cmd)) return undefined;
  const args = call.arguments.args ?? [];
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) return undefined;
  return verificationIdentity(cmd.replace(/\.cmd$/, ''), args, call.arguments.cwd, workspace);
}
