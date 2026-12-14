import type { NativeToolCall } from './chat';
import type { VerificationRecord } from '../data/types';
import { isVerificationCommand } from './agentCommandPolicy';
import { verificationIdentity } from './verificationIdentity';

/** Freeze the existing checks or the native discovery set. Keep a missing toolchain in the recovery flow. */
export function automaticVerificationCalls(workspace: string, report: unknown, existing?: VerificationRecord): NativeToolCall[] {
  const candidates = report as { checks?: unknown; unavailable?: unknown; complete?: unknown; omitted_checks?: unknown; incomplete_manifests?: unknown } | null;
  if (!Array.isArray(candidates?.checks) || !Array.isArray(candidates.unavailable) || candidates.unavailable.length) return [];
  if (candidates.complete === false || candidates.omitted_checks !== undefined && candidates.omitted_checks !== 0) return [];
  if (candidates.incomplete_manifests !== undefined && candidates.incomplete_manifests !== 0) return [];
  if (candidates.checks.length > 32 || (existing?.checks?.length || 0) > 32) return [];
  const rows = [...(existing?.checks || []).filter(check => check.failureKind !== 'environment'), ...candidates.checks];
  const calls = new Map<string, NativeToolCall>();
  for (const check of rows) {
    if (typeof check?.cmd !== 'string' || !Array.isArray(check.args) || !check.args.every((arg: unknown) => typeof arg === 'string')) return [];
    const args = { cmd: check.cmd, args: [...check.args], cwd: check.cwd || workspace, verification: true, timeout_secs: 120 };
    const call = { id: crypto.randomUUID(), name: 'exec_command', arguments: args };
    if (!isVerificationCommand(call)) return [];
    calls.set(verificationIdentity(args.cmd, args.args, args.cwd, workspace), call);
    if (calls.size > 32) return [];
  }
  return [...calls.values()];
}
