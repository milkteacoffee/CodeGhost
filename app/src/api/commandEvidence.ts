import { credentialOption, redactCredentialText } from './credentialRedaction';
import { commandFailureIdentity } from './progressGuard';

export interface CommandEvidence {
  command: string;
  cwd: string;
  stdout?: string;
  stderr?: string;
  truncated: boolean;
  identity?: string;
  verification?: boolean;
  recovered?: boolean;
  sandboxed?: boolean;
}

const clean = (value: string) => redactCredentialText(value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ''));
export function restoreCommandEvidence(value: unknown): CommandEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.command !== 'string' || typeof row.cwd !== 'string') return undefined;
  const bounded = (value: unknown, limit: number) => typeof value === 'string' ? clean(value).slice(0, limit) : undefined;
  return {
    identity: typeof row.identity === 'string' && /^command-sha256:[a-f0-9]{64}$/.test(row.identity) ? row.identity : undefined,
    verification: row.verification === true || undefined,
    recovered: row.recovered === true || undefined,
    sandboxed: typeof row.sandboxed === 'boolean' ? row.sandboxed : undefined,
    command: bounded(row.command, 2048)!, cwd: bounded(row.cwd, 1024)!,
    stdout: bounded(row.stdout, 6000), stderr: bounded(row.stderr, 3000),
    truncated: row.truncated === true || ([['command', 2048], ['cwd', 1024], ['stdout', 6000], ['stderr', 3000]] as const).some(([key, limit]) => typeof row[key] === 'string' && (row[key] as string).length > limit),
  };
}

export function captureCommandEvidence(args: Record<string, unknown>, workspace: string): CommandEvidence {
  const command = typeof args.cmd === 'string' ? args.cmd : '';
  const rawArgs = Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === 'string') : [];
  const argv = rawArgs.map((arg, index) => index > 0 && credentialOption.test(rawArgs[index - 1]) ? '[REDACTED]' : clean(arg));
  return restoreCommandEvidence({ command: [command, ...argv.map(arg => JSON.stringify(arg))].join(' '),
    cwd: typeof args.cwd === 'string' ? args.cwd : workspace, verification: args.verification === true,
    identity: commandFailureIdentity({ name: 'exec_command', arguments: args }, true) })!;
}
