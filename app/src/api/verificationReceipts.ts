import type { VerificationCheck } from '../data/types';
import type { ToolCall } from './tools';
import { verificationDigest, verificationIdentity } from './verificationIdentity';
import { checkReason } from './verificationScope';
import type { WorkspaceCodeVersion } from './workspaceVersion';

const digest = /^[a-f0-9]{64}$/;

export function discoveryDigest(calls: readonly ToolCall[], root: string) {
  if (!calls.length) return;
  const ids = new Set<string>();
  for (const { name, arguments: { cmd, args, cwd } } of calls) {
    if (name !== 'exec_command' || typeof cmd !== 'string' || !cmd.trim() || !Array.isArray(args)
      || !args.every((arg: unknown) => typeof arg === 'string') || cwd !== undefined && typeof cwd !== 'string') return;
    ids.add(verificationIdentity(cmd, args, cwd, root));
  }
  return ids.size === calls.length ? verificationDigest(JSON.stringify([...ids].sort())) : undefined;
}

export function receiptIdentity(check: VerificationCheck, root: string) {
  if (typeof check.cmd === 'string' && check.cmd.trim() && Array.isArray(check.args)
    && check.args.every(arg => typeof arg === 'string') && (check.cwd === undefined || typeof check.cwd === 'string')) {
    const id = verificationIdentity(check.cmd, check.args, check.cwd, root);
    return check.identityDigest === undefined || check.identityDigest === id ? id : undefined;
  }
  if (check.cmd === undefined && check.args === undefined && check.cwd === undefined
    && typeof check.identityDigest === 'string' && digest.test(check.identityDigest)) return check.identityDigest;
}

/** Only a fresh execution can settle conflicting snapshots of one command. */
export function mergeReceipt(previous: VerificationCheck | undefined, row: VerificationCheck): VerificationCheck {
  if (!previous || row.status === 'failed') return row;
  if (previous.status === 'failed') return previous;
  return { ...row, status: 'not-run', exitCode: undefined, diagnosticPreview: ['同一命令存在重复回执，需要重新验证。'] };
}

export function reusablePlatformReceipt(check: VerificationCheck, root: string, current?: WorkspaceCodeVersion) {
  return check.evidenceScope?.basis === 'platform-discovery' && !checkReason(check, current)
    ? receiptIdentity(check, root) : undefined;
}
