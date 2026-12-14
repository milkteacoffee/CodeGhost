import { persistentStorage } from './persistentKv';
export interface VerificationMemoryInput {
  command?: string;
  failedTests?: string[];
  diagnosticPreview?: string[];
  attempts?: number;
}

export interface VerificationMemoryHint {
  command: string;
  failedTests: string[];
  diagnostics: string[];
  resolutionFiles: string[];
  attempts: number;
  resolvedAt: string;
}

interface VerificationMemoryEntry extends VerificationMemoryHint {
  id: string;
  workspace: string;
  failedAt: string;
  resolved: boolean;
}

const STORAGE_KEY = 'codeghost.verification-memory.v1';
const MAX_WORKSPACES = 12;
const MAX_ENTRIES_PER_WORKSPACE = 24;

const trimList = (values: string[] | undefined, max = 6) => (values || [])
  .map(value => value.trim().slice(0, 320)).filter(Boolean).slice(0, max);

function workspaceKey(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `ws-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function readEntries(): VerificationMemoryEntry[] {
  try {
    const parsed = JSON.parse(persistentStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeEntries(entries: VerificationMemoryEntry[]): void {
  try {
    const workspaceOrder = Array.from(new Set(entries.slice().reverse().map(entry => entry.workspace))).slice(0, MAX_WORKSPACES);
    const bounded = workspaceOrder.flatMap(workspace => entries.filter(entry => entry.workspace === workspace).slice(-MAX_ENTRIES_PER_WORKSPACE));
    persistentStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
  } catch { /* 验证记忆不可用时不影响 Agent 主流程。 */ }
}

const commandKey = (command: string | undefined) => (command || '').trim().replace(/\s+/g, ' ').toLowerCase();
const diagnosticFiles = (values: string[] | undefined) => trimList(values).map(value => value.split(/\s+/)[0]).filter(Boolean);

export function recordVerificationFailure(workspacePath: string | undefined, input: VerificationMemoryInput): void {
  if (!workspacePath || !input.command) return;
  const entries = readEntries();
  entries.push({
    id: `verification-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    workspace: workspaceKey(workspacePath), command: commandKey(input.command),
    failedTests: trimList(input.failedTests), diagnostics: diagnosticFiles(input.diagnosticPreview), resolutionFiles: [],
    attempts: Math.max(1, input.attempts || 1), failedAt: new Date().toISOString(), resolvedAt: '', resolved: false,
  });
  writeEntries(entries);
}

export function recordVerificationSuccess(workspacePath: string | undefined, input: VerificationMemoryInput, changedFiles: string[]): void {
  if (!workspacePath || !input.command) return;
  const entries = readEntries();
  const candidate = entries.slice().reverse().find(entry => entry.workspace === workspaceKey(workspacePath) && entry.command === commandKey(input.command) && !entry.resolved);
  if (!candidate) return;
  candidate.resolved = true;
  candidate.resolvedAt = new Date().toISOString();
  candidate.attempts = Math.max(candidate.attempts, input.attempts || 1);
  candidate.resolutionFiles = trimList(changedFiles, 8);
  writeEntries(entries);
}

export function findVerificationHints(workspacePath: string | undefined, input: VerificationMemoryInput): VerificationMemoryHint[] {
  if (!workspacePath) return [];
  const workspace = workspaceKey(workspacePath);
  const tests = new Set(trimList(input.failedTests).map(value => value.toLowerCase()));
  const files = new Set(diagnosticFiles(input.diagnosticPreview).map(value => value.toLowerCase()));
  const command = commandKey(input.command);
  return readEntries().filter(entry => entry.workspace === workspace && entry.resolved && (
    entry.command === command || entry.failedTests.some(value => tests.has(value.toLowerCase())) || entry.diagnostics.some(value => files.has(value.toLowerCase()))
  )).slice(-3).reverse().map(({ command: savedCommand, failedTests, diagnostics, resolutionFiles, attempts, resolvedAt }) => ({
    command: savedCommand, failedTests, diagnostics, resolutionFiles, attempts, resolvedAt,
  }));
}

export function getVerificationMemoryStats(): { workspaces: number; entries: number; resolved: number } {
  const entries = readEntries();
  return { workspaces: new Set(entries.map(entry => entry.workspace)).size, entries: entries.length, resolved: entries.filter(entry => entry.resolved).length };
}

export function clearVerificationMemory(): void {
  try { persistentStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}
