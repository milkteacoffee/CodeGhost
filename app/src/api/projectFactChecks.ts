import type { VerificationCheck, VerificationRecord } from '../data/types';
import type { FactSource, FactVersion } from './historyTypes';
import { verificationDigest, verificationIdentity } from './verificationIdentity';
import { verificationVersionStatus, type WorkspaceCodeVersion } from './workspaceVersion';

import type { NativeToolCall } from './chat';
import { redactCredentialText } from './credentialRedaction';

export interface FactCheck { identity: string; label: string; paths: string[] }
export interface FactIndex { global: string; checks: Record<string, string> }
const digest = /^[a-f0-9]{64}$/;
function key(check: VerificationCheck, root: string) {
  if (check.cmd && Array.isArray(check.args)) return verificationIdentity(check.cmd, check.args, check.cwd, root);
  return check.identityDigest || '';
}
export function validFactCheck(value?: FactCheck): value is FactCheck {
  return !!value && digest.test(value.identity) && typeof value.label === 'string'
    && value.label.length > 0 && value.label.length <= 120 && Array.isArray(value.paths)
    && value.paths.length > 0 && value.paths.length <= 12 && value.paths.every(path =>
      typeof path === 'string' && path.length > 0 && path.length <= 180 && !/[:\\\r\n]|^\/|(?:^|\/)\.\.(?:\/|$)/.test(path));
}

// UI metadata only. Never reconstruct a command or grant file access from this record.
export function availableFactChecks(record: VerificationRecord | undefined, root: string): FactCheck[] {
  if (!record?.platformChecks || !root || !record.codeVersion?.runtimeId || !record.codeVersion.environmentFingerprint) return [];
  const result = new Map<string, FactCheck>();
  for (const check of record.checks ?? []) {
    if (check.status !== 'passed' || check.exitCode !== 0 || check.evidenceScope?.basis !== 'platform-discovery'
      || !check.codeVersion || verificationVersionStatus(check.codeVersion, record.codeVersion) !== 'valid') continue;
    const identity = key(check, root);
    const binding = { identity, label: redactCredentialText(check.command || check.cmd || '项目检查').slice(0,120),
      paths: check.evidenceScope.paths.map(path => path.replaceAll('\\', '/')) };
    if (validFactCheck(binding)) result.set(identity, binding);
  }
  return [...result.values()];
}

export function factBinding(source: FactSource) {
  return source.kind === 'user' && validFactCheck(source.check) ? source.check : undefined;
}

export function factExport(fact: FactVersion) {
  const check = factBinding(fact.source);
  return JSON.stringify({ format: 'codeghost-project-fact-v1', title: fact.title, content: fact.content,
    version: fact.version, state: fact.state, ...(check ? { check: check.label, paths: check.paths } : {}) }, null, 2);
}

// Keep the complete frozen contract for final validation.
export function pendingChecks(calls: NativeToolCall[], record: VerificationRecord | undefined,
  root: string, current: WorkspaceCodeVersion) {
  if (!record?.platformChecks || record.status !== 'not-run' || !record.checks?.some(c => c.status === 'not-run')
    || verificationVersionStatus(record.codeVersion, current) !== 'valid') return calls;
  const valid = new Set(availableFactChecks(record, root).map(c => c.identity));
  const remaining = calls.filter(({ arguments: { cmd, args, cwd } }) => typeof cmd !== 'string' ||
    !Array.isArray(args) || !args.every(arg => typeof arg === 'string') || !valid.has(verificationIdentity(cmd, args, cwd, root)));
  return remaining.length ? remaining : calls;
}

export function indexProjectFacts(facts: FactVersion[]): FactIndex {
  const groups = new Map<string, string[]>();
  for (const fact of facts) {
    const id = factBinding(fact.source)?.identity ?? '';
    const bucket = groups.get(id) ?? [];
    bucket.push(verificationDigest(JSON.stringify(fact)));
    groups.set(id, bucket);
  }
  const hash = (items: string[]) => verificationDigest(JSON.stringify(items.sort()));
  const global = hash(groups.get('') ?? []);
  groups.delete('');
  return { global, checks: Object.fromEntries([...groups].map(([id, items]) => [id, hash(items)])) };
}

// Undefined means that the original full recheck remains mandatory.
export function affectedChecks(before: FactIndex | undefined, after: FactIndex | undefined,
  record: VerificationRecord, root: string, version?: WorkspaceCodeVersion) {
  if (!version?.runtimeId || !version.environmentFingerprint || !before?.checks || !after?.checks || !digest.test(before.global) || before.global !== after.global
    || !record.platformChecks || !record.checks?.length || verificationVersionStatus(record.codeVersion, version) !== 'valid') return;
  const ids = new Set([...Object.keys(before.checks), ...Object.keys(after.checks)]);
  if ([...ids].some(id => !digest.test(id) || [before.checks[id], after.checks[id]].some(value => value !== undefined && !digest.test(value)))) return;
  const changed = [...ids].filter(id => before.checks[id] !== after.checks[id]);
  const keys = record.checks.map(check => key(check, root));
  if (!changed.length || keys.some(id => !digest.test(id)) || !changed.every(id => keys.includes(id))) return;
  return new Set(changed);
}

export function preserveFactCheck(check: VerificationCheck, affected: Set<string> | undefined, root: string, current?: WorkspaceCodeVersion) {
  return !!affected && !affected.has(key(check, root)) && check.exitCode === 0 &&
    check.evidenceScope?.basis === 'platform-discovery' && verificationVersionStatus(check.codeVersion, current) === 'valid';
}
