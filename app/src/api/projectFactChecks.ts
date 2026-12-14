import type { VerificationCheck, VerificationRecord } from '../data/types';
import type { FactSource, FactVersion } from './historyTypes';
import { verificationDigest, verificationIdentity } from './verificationIdentity';
import { discoveryDigest, receiptIdentity, reusablePlatformReceipt } from './verificationReceipts';
import { checkReason, validCheckPath } from './verificationScope';
import { verificationVersionStatus, type WorkspaceCodeVersion } from './workspaceVersion';

import type { NativeToolCall } from './chat';
import { redactCredentialText } from './credentialRedaction';

export interface FactCheck { identity: string; label: string; paths: string[] }
export interface FactIndex { global: string; checks: Record<string, string> }
const digest = /^[a-f0-9]{64}$/;
function uniqueKeys(record: VerificationRecord, root: string) {
  if (!root.trim() || !Array.isArray(record.checks) || !record.checks.length) return;
  const ids = new Set<string>();
  for (const check of record.checks) {
    const id = check && receiptIdentity(check, root);
    if (!id || ids.has(id)) return;
    ids.add(id);
  }
  return ids;
}

export function trustedPlatformSnapshot(record: VerificationRecord, root: string, current?: WorkspaceCodeVersion) {
  if (!record.platformChecks) return true;
  if (!uniqueKeys(record, root)) return false;
  if (record.status === 'passed' && (checkReason(record, current) || record.checks!.some(c => c.status !== 'passed'))) return false;
  return record.checks!.every(c => c.status !== 'passed' || !!reusablePlatformReceipt(c, root, current));
}
export function validFactCheck(value?: FactCheck): value is FactCheck {
  return !!value && digest.test(value.identity) && typeof value.label === 'string'
    && value.label.length > 0 && value.label.length <= 120 && Array.isArray(value.paths)
    && value.paths.length > 0 && value.paths.length <= 12 && value.paths.every(path =>
      validCheckPath(path) && path.length <= 180 && !path.includes('\\'));
}

// UI metadata only. Never reconstruct a command or grant file access from this record.
export function availableFactChecks(record: VerificationRecord | undefined, root: string): FactCheck[] {
  if (!record?.platformChecks || !trustedPlatformSnapshot(record, root, record.codeVersion)) return [];
  const result = new Map<string, FactCheck>();
  for (const check of record.checks ?? []) {
    const identity = reusablePlatformReceipt(check, root, record.codeVersion);
    if (!identity || !check.evidenceScope) continue;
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

export function sameDiscovery(calls: NativeToolCall[], record: VerificationRecord, root: string) {
  return !!record.discoveryDigest && record.discoveryDigest === discoveryDigest(calls, root);
}

function sameProjectChecks(calls: NativeToolCall[], record: VerificationRecord, root: string) {
  const keys = uniqueKeys(record, root);
  if (!keys || keys.size !== calls.length) return false;
  return calls.every(({ name, arguments: { cmd, args, cwd } }) => name === 'exec_command' && typeof cmd === 'string'
    && Array.isArray(args) && args.every(arg => typeof arg === 'string') && (cwd === undefined || typeof cwd === 'string')
    && keys.delete(verificationIdentity(cmd, args, cwd, root)));
}

// Compare discovery separately: merging the frozen commands can hide removed checks.
export function pendingChecks(calls: NativeToolCall[], record: VerificationRecord | undefined,
  root: string, current: WorkspaceCodeVersion, discovered = calls) {
  if (!record?.platformChecks || record.status !== 'not-run' || !record.checks?.some(c => c.status === 'not-run')
    || !sameDiscovery(discovered, record, root) || !sameProjectChecks(calls, record, root)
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
    || !record.platformChecks || !trustedPlatformSnapshot(record, root, version)
    || verificationVersionStatus(record.codeVersion, version) !== 'valid') return;
  const ids = new Set([...Object.keys(before.checks), ...Object.keys(after.checks)]);
  if ([...ids].some(id => !digest.test(id) || [before.checks[id], after.checks[id]].some(value => value !== undefined && !digest.test(value)))) return;
  const changed = [...ids].filter(id => before.checks[id] !== after.checks[id]);
  const keys = uniqueKeys(record, root);
  if (!changed.length || !keys || !changed.every(id => keys.has(id))) return;
  return new Set(changed);
}

export function preserveFactCheck(check: VerificationCheck, affected: Set<string> | undefined, root: string, current?: WorkspaceCodeVersion) {
  if (!affected) return false;
  const id = reusablePlatformReceipt(check, root, current);
  return !!id && !affected.has(id);
}
