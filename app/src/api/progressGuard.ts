import type { ToolCall, ToolResult } from './tools';
import { verificationDigest } from './verificationIdentity';
import { redactCredentialData } from './credentialRedaction';
import { readCommandTarget, successfulReadTargets } from './readRecovery';
import { commandEnvironmentUnavailable, commandRecoveryBlocked, commandRecoveryIdentity, commandSucceeded } from './commandOutcome';
export { commandRecoveryBlocked } from './commandOutcome';

const commandIdentity = (key: string) => /^command-sha256:[a-f0-9]{64}$/.test(key)
  ? key : `command-sha256:${verificationDigest(key)}`;

/** Migrate legacy JSON identities before redaction, preserving exact argv/cwd matching. */
export function sanitizeCommandFailureSnapshot(seed: CommandFailureSnapshot): CommandFailureSnapshot {
  return seed.map(([key, detail]) => {
    const sanitized = redactCredentialData(detail);
    if (sanitized.recoveryIdentity && (!sanitized.environment || !/^[a-f0-9]{64}$/.test(sanitized.recoveryIdentity))) {
      delete sanitized.recoveryIdentity;
    }
    return [commandIdentity(key), sanitized];
  });
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** 跟踪未完成的文件编辑。只记录目标与失败类别，不保存源码或错误中的凭据。 */
export type EditFailureSnapshot = Array<[string, { tool: string; path: string; blocked: boolean }]>;
export type CommandFailureSnapshot = Array<[string, { cmd: string; blocked: boolean; exitCode: number | null;
  readTarget?: string; recoveryIdentity?: string; environment?: boolean; verification?: boolean; approvalPending?: boolean }]>;

export function commandFailureIdentity(call: ToolCall, includeVerification = false): string | undefined {
  if (call.name !== 'exec_command' || call.arguments.verification === true && !includeVerification) return undefined;
  const cmd = typeof call.arguments.cmd === 'string' ? call.arguments.cmd.trim() : '';
  if (!cmd) return undefined;
  const args = Array.isArray(call.arguments.args) ? call.arguments.args : [];
  const cwd = typeof call.arguments.cwd === 'string' ? call.arguments.cwd : '';
  return commandIdentity(JSON.stringify(call.arguments.verification === true ? [cmd, args, cwd, true] : [cmd, args, cwd]));
}

export function createEditFailureGuard(seed: EditFailureSnapshot = []) {
  const pending = new Map(structuredClone(seed));
  const target = (call: ToolCall) => {
    if (['write_file', 'replace_text', 'delete_file', 'remove_empty_dir', 'create_dir'].includes(call.name)) {
      const path = call.arguments.path;
      if (typeof path !== 'string' || !path.trim()) return [];
      // 保守匹配，不折叠 ..、大小写或符号链接；不能用另一路径的成功清除失败。
      const operation = ['write_file', 'replace_text'].includes(call.name) ? 'content' : call.name;
      return [{ key: JSON.stringify([operation, path.replace(/\\/g, '/')]), path, tool: call.name }];
    }
    if (call.name === 'batch_replace' && Array.isArray(call.arguments.edits)) {
      return [...new Set(call.arguments.edits.map((edit: { path?: unknown }) => edit?.path)
        .filter((path: unknown): path is string => typeof path === 'string' && Boolean(path.trim())))]
        .map(path => ({ key: JSON.stringify(['content', path.replace(/\\/g, '/')]), path, tool: call.name }));
    }
    if (call.name === 'rename_symbol' && typeof call.arguments.path === 'string' && call.arguments.path.trim()) {
      const path = call.arguments.path;
      return [{ key: JSON.stringify(['content', path.replace(/\\/g, '/')]), path, tool: call.name }];
    }
    return [];
  };
  return {
    observe(call: ToolCall, result: ToolResult) {
      const items = target(call);
      if (!items.length) return;
      const report = result.result as { status?: string; changed?: string[]; reverted?: string[]; conflicts?: string[] } | undefined;
      const batchPartial = ['batch_replace', 'rename_symbol'].includes(call.name)
        && (report?.status === 'recovery_required' || report?.status === 'rolled_back' || Boolean(report?.conflicts?.length));
      const successfulPaths = new Set((report?.changed || []).map(path => path.replace(/\\/g, '/')));
      const blocked = /拒绝|未授权|权限|禁止|阻止|安全|denied|permission|not.allowed|blocked|EACCES|EPERM/i.test(result.error || '');
      for (const item of items) {
        if (result.success && result.result?.success !== false && !batchPartial
          || (result.success && successfulPaths.has(item.path.replace(/\\/g, '/')) && !batchPartial)) {
          pending.delete(item.key);
          if (call.name === 'remove_empty_dir') pending.delete(JSON.stringify(['delete_file', item.path.replace(/\\/g, '/')]));
        } else {
          pending.set(item.key, { tool: item.tool, path: item.path, blocked });
        }
      }
    },
    snapshot: () => structuredClone([...pending.entries()]),
    incomplete: () => pending.size > 0,
    recoverable: () => [...pending.values()].some(item => !item.blocked),
    describe: () => JSON.stringify([...pending.values()].slice(0, 12)),
  };
}

/** 检测整轮失败的重复调用或短周期；成功读取或等待进程不被视为卡住。 */
/** 跟踪普通 exec_command 的失败。验证命令由 verificationState 单独负责，避免两套账互相覆盖。 */
export function createCommandFailureGuard(seed: CommandFailureSnapshot = [], workspace = '', includeVerification = false) {
  const pending = new Map(sanitizeCommandFailureSnapshot(seed));
  return {
    observe(call: ToolCall, result: ToolResult) {
      let recovered: Set<string> | undefined;
      for (const [key, failure] of pending) {
        if (!failure.readTarget || failure.blocked || failure.approvalPending || failure.verification) continue;
        recovered ??= new Set(successfulReadTargets(call, result, workspace));
        if (recovered.has(failure.readTarget)) pending.delete(key);
      }
      const key = commandFailureIdentity(call, includeVerification);
      if (!key) return;
      const payload = result.result && typeof result.result === 'object'
        ? result.result as { success?: boolean; cancelled?: boolean; exit_code?: number | null }
        : undefined;
      const passed = commandSucceeded(call, result);
      if (passed) {
        // 同一读取命令也须由上面的完整回执解除失败，不能仅凭退出码。
        if (pending.get(key)?.readTarget) return;
        pending.delete(key);
        const recoveryIdentity = commandRecoveryIdentity(call, workspace);
        for (const [identity, failure] of pending) {
          if (!failure.blocked && failure.verification === (call.arguments.verification === true || undefined)
            && recoveryIdentity && failure.recoveryIdentity === recoveryIdentity) pending.delete(identity);
        }
        return;
      }
      const approvalPending = result.commandNotStarted || pending.get(key)?.approvalPending;
      const blocked = !!approvalPending || commandRecoveryBlocked(result);
      const exitCode = typeof payload?.exit_code === 'number' ? payload.exit_code : null;
      const denied = /拒绝|未授权|权限|禁止|阻止|安全|denied|permission|not.allowed|blocked|EACCES|EPERM/i.test(result.error || '');
      const readTarget = blocked || denied ? undefined : readCommandTarget(call, workspace);
      const environment = commandEnvironmentUnavailable(result);
      const recoveryIdentity = environment ? commandRecoveryIdentity(call, workspace) : undefined;
      pending.set(key, { cmd: String(call.arguments.cmd).trim(), blocked, exitCode,
        ...(approvalPending ? { approvalPending: true } : {}),
        ...(readTarget ? { readTarget } : {}), ...(environment ? { environment: true } : {}),
        ...(call.arguments.verification === true ? { verification: true } : {}),
        ...(recoveryIdentity ? { recoveryIdentity } : {}) });
    },
    snapshot: () => structuredClone([...pending.entries()]),
    incomplete: () => pending.size > 0,
    approvalPending: () => [...pending.values()].some(item => item.approvalPending),
    requiresApproval: (call: ToolCall) => {
      const key = commandFailureIdentity(call);
      return !!key && pending.get(key)?.approvalPending === true;
    },
    executionPending: () => pending.size > 0 && [...pending.values()].every(item => item.environment && !item.blocked),
    recoverable: () => [...pending.values()].some(item => !item.blocked),
    describe: () => JSON.stringify([...pending.values()].slice(0, 8).map(item => ({ command: 'exec_command', blocked: item.blocked, exitCode: item.exitCode }))),
  };
}

/** 检测整轮失败的重复调用或短周期；成功读取或等待进程不被视为卡住。 */
export function createProgressGuard() {
  const history: string[] = [];
  return (calls: ToolCall[], results: ToolResult[]): 'continue' | 'replan' | 'stop' => {
    const failed = results.length === calls.length && results.length > 0 && results.every((result, index) => {
      if (calls[index].name === 'exec_command' && commandSucceeded(calls[index], result)) return false;
      const payload = result.result as { success?: boolean; exit_code?: number } | undefined;
      return !result.success || payload?.success === false || (typeof payload?.exit_code === 'number' && payload.exit_code !== 0);
    });
    if (!failed) { history.length = 0; return 'continue'; }
    const signature = stable(calls.map(call => ({ name: call.name, arguments: call.arguments })));
    history.push(signature);
    if (history.length > 15) history.shift();
    let shouldReplan = false;
    for (let period = 1; period <= 3; period += 1) {
      let repeats = 1;
      while (history.length >= (repeats + 1) * period) {
        const offset = history.length - (repeats + 1) * period;
        if (!history.slice(offset, offset + period).every((value, index) => value === history[history.length - period + index])) break;
        repeats += 1;
      }
      if (repeats >= 5) return 'stop';
      if (repeats === 3) shouldReplan = true;
    }
    return shouldReplan ? 'replan' : 'continue';
  };
}
