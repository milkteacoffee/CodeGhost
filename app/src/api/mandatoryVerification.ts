import type { VerificationCheck, VerificationRecord } from '../data/types';
import type { ToolCall } from './tools';
import { verificationIdentity } from './verificationIdentity';
import type { WorkspaceCodeVersion } from './workspaceVersion';
import { checkReason, validCheckPath } from './verificationScope';
import { discoveryDigest, mergeReceipt, receiptIdentity, reusablePlatformReceipt } from './verificationReceipts';

/** 输入为本轮完整门禁的结果。仅跳过有当前版本零退出证据的相同项目检查。 */
export function pendingProjectChecks<T extends ToolCall>(calls: T[], checked: VerificationRecord, workspace: string): T[] {
  if (!checked.platformChecks || !checked.codeVersion) return calls;
  const passed = new Set<string>();
  const seen = new Set<string>();
  for (const check of checked.checks ?? []) {
    const id = receiptIdentity(check, workspace);
    if (!id || seen.has(id)) return calls;
    seen.add(id);
    if (reusablePlatformReceipt(check, workspace, checked.codeVersion)) passed.add(id);
  }
  return calls.filter(({ arguments: { cmd, args, cwd } }) => !passed.has(verificationIdentity(cmd, args || [], cwd, workspace)));
}

/** 只有宿主发现的固定命令、真实退出码和当前代码版本共同匹配，才能解除写入验证债务。 */
export function enforceVerificationGate(workspace: string, expected: readonly ToolCall[], record: VerificationRecord | undefined,
  current: WorkspaceCodeVersion | undefined, scope: { runId: string; paths: string[]; reason?: string; discovered?: readonly ToolCall[] }): VerificationRecord {
  const source = record?.checks?.length ? record.checks : record ? [record] : [];
  const evidence = new Map<string, VerificationCheck>();
  const validScope = !!scope.runId.trim() && !!scope.paths.length && scope.paths.every(validCheckPath);
  for (const check of source) {
    const id = receiptIdentity(check, workspace);
    const reason = scope.reason || (!id ? '命令身份缺失或不一致' : !validScope ? '检查范围不完整'
      : checkReason(check, current, !!record?.discoveryDigest));
    const row = check.status === 'passed' && reason
      ? { ...check, status: 'not-run' as const, exitCode: undefined, diagnosticPreview: [reason] } : check;
    const key = id ?? `legacy:${evidence.size}`;
    evidence.set(key, mergeReceipt(evidence.get(key), row));
  }
  const required = new Map<string, VerificationCheck>();
  for (const call of expected) {
    const { cmd, args = [], cwd = workspace } = call.arguments;
    const key = verificationIdentity(cmd, args, cwd, workspace);
    const previous = evidence.get(key);
    required.set(key, previous?.status === 'passed' ? { ...previous, evidenceScope: {
      runId: previous.evidenceScope?.runId ?? scope.runId, paths: [...scope.paths], basis: 'platform-discovery',
      recordedAt: previous.evidenceScope?.recordedAt ?? new Date().toISOString() } }
      : { ...previous, cmd, args: [...args], cwd, command: [cmd, ...args].join(' '),
        status: previous?.status === 'failed' && previous.exitCode !== 0 ? 'failed' : 'not-run',
        exitCode: previous?.status === 'failed' && previous.exitCode !== 0 ? previous.exitCode : undefined,
        diagnosticPreview: previous?.diagnosticPreview?.length ? previous.diagnosticPreview : ['必需检查尚无当前版本的成功回执。'] });
  }
  const checks = [...required.values(), ...[...evidence].filter(([id]) => !required.has(id)).map(([, row]) => row)];
  const failed = checks.find(check => check.status === 'failed');
  const pending = checks.find(check => check.status !== 'passed');
  const passed = !scope.reason && !!current && expected.length > 0 && !failed && !pending
    && [...required.values()].every(check => check.status === 'passed' && check.exitCode === 0);
  const selected = failed || pending;
  return { ...record, ...selected, checks, platformChecks: true, writeGateRequired: true, status: passed ? 'passed' : failed ? 'failed' : 'not-run',
    discoveryDigest: discoveryDigest(scope.discovered ?? expected, workspace),
    exitCode: passed ? 0 : selected?.exitCode, codeVersion: current,
    diagnosticPreview: passed ? [] : [scope.reason || (!expected.length ? '未建立可执行的必需验证合同；改动保持未验证。'
      : !current ? '无法核对当前代码版本；改动保持未验证。' : '仍有必需检查未通过；模型总结不能替代执行证据。')],
    evidenceScope: { runId: scope.runId, paths: [...scope.paths], basis: 'platform-discovery', recordedAt: new Date().toISOString() } };
}

/** 对可能通过脚本、MCP或电脑操作修改本地文件的通道，收尾时必须比较宿主工作区版本。 */
export function mayWriteWorkspace(call: ToolCall): boolean {
  return ['exec_command', 'start_process', 'process_write_stdin', 'mcp_call_tool', 'mcp_code_mode', 'git_pull', 'git_clone'].includes(call.name)
    || call.name === 'computer_use' && call.arguments.action !== 'observe';
}
