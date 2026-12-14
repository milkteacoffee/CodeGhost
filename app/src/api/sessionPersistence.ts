import type { Session, VerificationRecord } from '../data/types';
import { redactCredentialData } from './credentialRedaction';
import { verificationIdentity } from './verificationIdentity';
import { sanitizeCommandFailureSnapshot } from './progressGuard';
import { sessionContextEpoch } from './contextEpoch';

/** Saved verification identities with removed credentials are display-only history. */
function redactVerification(original: VerificationRecord | undefined, saved: VerificationRecord | undefined, workspace: string) {
  if (!original || !saved) return;
  const identity = (value: VerificationRecord) => JSON.stringify([value.cmd, value.args, value.cwd]);
  if (identity(original) !== identity(saved)) {
    if (original.cmd) saved.identityDigest = verificationIdentity(original.cmd, original.args || [], original.cwd, workspace);
    delete saved.cmd;
    delete saved.args;
    delete saved.cwd;
    saved.diagnosticPreview = [...(saved.diagnosticPreview || []), '命令中的凭据已从历史记录移除，请重新确认验证命令。'].slice(-8);
  }
  original.checks?.forEach((check, index) => redactVerification(check, saved.checks?.[index], workspace));
}

/** Only the saved copy changes; runtime argv, permissions and stream state remain untouched. */
export function sanitizeSessionStorage<T>(value: T): T {
  const saved = redactCredentialData(value);
  const source = value as { work?: Session[]; code?: Session[] };
  const target = saved as { work?: Session[]; code?: Session[] };
  for (const mode of ['work', 'code'] as const) {
    if (!Array.isArray(source?.[mode]) || !Array.isArray(target?.[mode])) continue;
    source[mode]!.forEach((session, index) => {
      const next = target[mode]![index];
      if (!session || !next) return;
      const epoch = sessionContextEpoch(session);
      if (epoch) next.contextEpoch = epoch;
      else delete next.contextEpoch;
      const workspace = session.workspacePath || '';
      if (session.continuationState && next.continuationState) {
        next.continuationState.commands = sanitizeCommandFailureSnapshot(session.continuationState.commands);
      }
      redactVerification(session.lastVerification, next.lastVerification, workspace);
      redactVerification(session.continuationState?.verification, next.continuationState?.verification, workspace);
      session.messages?.forEach((message, messageIndex) => redactVerification(message.verification, next.messages?.[messageIndex]?.verification, workspace));
    });
  }
  return saved;
}

export function serializeSessionStorage(value: unknown): string {
  return JSON.stringify(sanitizeSessionStorage(value));
}

export function createSessionSerializer() {
  const cache = new WeakMap<Session, string>();
  const encode = (session: Session) => {
    const cached = cache.get(session);
    if (cached !== undefined) return cached;
    const value = JSON.stringify(sanitizeSessionStorage({ work: [session] }).work[0]);
    cache.set(session, value);
    return value;
  };
  return (sessions: { work: Session[]; code?: Session[] }) => `{"work":[${sessions.work.map(encode).join(',')}]${sessions.code ? `,"code":[${sessions.code.map(encode).join(',')}]` : ''}}`;
}
