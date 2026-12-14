import type { VerificationCheck, VerificationRecord } from '../data/types';
import type { ToolCall } from './tools';
import { redactCredentialText } from './credentialRedaction';
import { verificationIdentity } from './verificationIdentity';
import { commandRecoveryIdentity } from './commandOutcome';
import { verificationVersionStatus } from './workspaceVersion';

/** A passing command resolves only its own previous result; edits invalidate earlier passes. */
export function createVerificationState(workspace = '', seed?: VerificationRecord) {
  const checks = new Map<string, VerificationCheck>();
  const required = new Set<string>();
  let attempts = seed?.attempts || 0;
  let edited = seed?.status === 'not-run';
  let writeGateRequired = seed?.writeGateRequired === true;
  let invalidationDiagnostic = seed?.status === 'not-run' && !seed.checks?.length ? seed.diagnosticPreview : undefined;
  let awaitingExecution = seed?.status === 'not-run' && Boolean(seed.checks?.length) && seed.checks!.every(check => check.status === 'passed');
  for (const item of seed?.checks?.length ? seed.checks : seed ? [seed] : []) {
    if (!item.cmd && !item.command && !/^[a-f0-9]{64}$/.test(item.identityDigest || '') && item.status === 'not-run') continue;
    // 旧记录只有展示文本时不能猜测 argv，更不能被任意成功命令销账。
    const key = item.cmd ? verificationIdentity(item.cmd, item.args || [], item.cwd, workspace)
      : /^[a-f0-9]{64}$/.test(item.identityDigest || '') ? item.identityDigest! : `legacy:${checks.size}`;
    checks.set(key, structuredClone(item));
    if (seed?.platformChecks) required.add(key);
  }
  const snapshot = (repairRounds: number): VerificationRecord | undefined => {
    const values = Array.from(checks.values(), item => ({ ...item, args: item.args && [...item.args],
      failedTests: item.failedTests?.map(redactCredentialText), diagnosticPreview: item.diagnosticPreview?.map(redactCredentialText) }));
    if (!values.length) return edited || awaitingExecution ? { status: 'not-run', attempts, repairRounds, ...(writeGateRequired ? { writeGateRequired: true as const } : {}),
      ...(invalidationDiagnostic?.length ? { diagnosticPreview: invalidationDiagnostic } : {}) } : undefined;
    const failed = values.filter(item => item.status === 'failed');
    const pending = values.filter(item => item.status === 'not-run');
    if (awaitingExecution && !failed.length && !pending.length) return { status: 'not-run', attempts, repairRounds, checks: values, ...(writeGateRequired ? { writeGateRequired: true as const } : {}),
      ...(invalidationDiagnostic?.length ? { diagnosticPreview: invalidationDiagnostic } : {}) };
    const selected = (required.size && pending[0]) || failed[0] || pending[0] || values.at(-1)!;
    const unresolved = failed.length ? failed : pending;
    return { ...selected, checks: values, attempts, repairRounds, ...(required.size ? { platformChecks: true as const } : {}), ...(writeGateRequired ? { writeGateRequired: true as const } : {}),
      diagnosticCount: failed.reduce((sum, item) => sum + (item.diagnosticCount || 0), 0),
      testFailureCount: failed.reduce((sum, item) => sum + (item.testFailureCount || 0), 0),
      failedTests: failed.flatMap(item => item.failedTests || []).slice(0, 8),
      diagnosticPreview: unresolved.flatMap(item => item.diagnosticPreview || []).slice(0, 8) };
  };
  return {
    snapshot,
    expect(calls: ToolCall[], repairRounds: number) {
      for (const call of calls) {
        const { cmd, args, cwd = workspace } = call.arguments as { cmd: string; args: string[]; cwd?: string };
        const key = verificationIdentity(cmd, args, cwd, workspace);
        required.add(key);
        const previous = checks.get(key);
        checks.set(key, { cmd, args: [...args], cwd, command: [cmd, ...args].join(' '),
          status: 'not-run', attempts: previous?.attempts || 0, repairRounds });
      }
      return snapshot(repairRounds)!;
    },
    requireExecution(repairRounds: number) {
      awaitingExecution = true;
      return snapshot(repairRounds)!;
    },
    invalidate(repairRounds: number, diagnostic?: string, requireWriteGate = true) {
      edited = true;
      writeGateRequired ||= requireWriteGate;
      invalidationDiagnostic = diagnostic ? [redactCredentialText(diagnostic)] : undefined;
      for (const [key, item] of checks) {
        if (item.status === 'passed' || required.has(key)) checks.set(key, { ...item, status: 'not-run', exitCode: undefined,
          diagnosticCount: 0, testFailureCount: 0, failedTests: [], diagnosticPreview: invalidationDiagnostic || [] });
      }
      return snapshot(repairRounds)!;
    },
    observe(call: ToolCall, evidence: VerificationCheck, repairRounds: number) {
      awaitingExecution = false;
      invalidationDiagnostic = undefined;
      const cmd = String(call.arguments.cmd || '');
      const args = Array.isArray(call.arguments.args) ? [...call.arguments.args] as string[] : [];
      const cwd = typeof call.arguments.cwd === 'string' && call.arguments.cwd ? call.arguments.cwd : workspace;
      // Preserve argv boundaries and executable paths. Similar command text is not proof of the same check.
      const key = verificationIdentity(cmd, args, cwd, workspace);
      if (evidence.codeVersion) {
        for (const [id, item] of checks) {
          if (id !== key && item.status === 'passed' && verificationVersionStatus(item.codeVersion,evidence.codeVersion)!=='valid') {
            checks.set(id, { ...item, status: 'not-run', diagnosticPreview: ['代码版本已变化，需要重新运行此项检查。'] });
          }
        }
      }
      const previous = checks.get(key);
      let recoveredAttempts = 0;
      const recoveryIdentity = evidence.status === 'passed' ? commandRecoveryIdentity(call, workspace) : undefined;
      for (const [identity, item] of checks) {
        if (identity !== key && !required.has(identity) && recoveryIdentity && item.status === 'not-run' && item.failureKind === 'environment'
          && commandRecoveryIdentity({ name: 'exec_command', arguments: { cmd: item.cmd, args: item.args, cwd: item.cwd } }, workspace) === recoveryIdentity) {
          recoveredAttempts += item.attempts || 0;
          checks.delete(identity);
        }
      }
      const check: VerificationCheck = { ...evidence,
        failedTests: evidence.failedTests?.map(redactCredentialText), diagnosticPreview: evidence.diagnosticPreview?.map(redactCredentialText),
        cmd, args, cwd: cwd || undefined,
        command: [cmd, ...args].join(' '), attempts: (previous?.attempts || 0) + recoveredAttempts + 1, repairRounds };
      checks.set(key, check);
      attempts++;
      return { check, verification: snapshot(repairRounds)! };
    },
  };
}

export function pendingVerificationCommands(verification?: VerificationRecord): string {
  return (verification?.checks || []).filter(item => item.status !== 'passed').map(item =>
    !item.cmd ? '- 历史验证缺少可执行的命令身份，请重新确认验证命令；历史失败仍未解决。'
      : `- ${item.status === 'failed' ? '尚未解决的失败' : '改动后需要复查'}：${JSON.stringify({ cmd: item.cmd, args: item.args, cwd: item.cwd, verification: true })}`
        + (item.status === 'not-run' && item.diagnosticPreview?.length ? `；待验证原因：${JSON.stringify(item.diagnosticPreview)}` : ''),
  ).join('\n');
}
