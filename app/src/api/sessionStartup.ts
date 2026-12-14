import type { Session } from '../data/types';
import { validContextMessages } from './sessionContextReplay';
import { rememberHistoryRevision } from './historyRevision';
import { validHistoryReference } from './historyStore';

export type SessionStartupFailure = 'corrupt' | 'read' | 'timeout';
export type SessionStartupResult<Value> = { status: 'ready'; value: Value }
  | { status: 'failed'; reason: SessionStartupFailure };
export interface StartupSnapshot {
  sessions: string | null;
  prefs: string | null;
  processRegistry: string | null;
}
export const SESSION_STARTUP_TIMEOUT_MS = 12_000;
export const SESSION_STARTUP_MESSAGES: Record<SessionStartupFailure, string> = {
  corrupt: '历史会话格式损坏或暂不兼容，未覆盖原记录。请恢复有效记录后重试读取。',
  read: '暂时无法读取历史会话，未覆盖原记录。请检查存储是否可用，然后重试读取。',
  timeout: '读取历史会话超时，未覆盖原记录。请稍后重试读取。',
};

class SessionStartupFormatError extends Error {}
const messageTypes = new Set(['user', 'agent', 'steps', 'tools', 'done', 'text', 'error', 'thinking', 'plan', 'activity']);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalRecords = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.every(record));

function validMessage(value: unknown): boolean {
  if (!record(value) || !messageTypes.has(value.t as string)) { return false; }
  if (value.historyRef !== undefined && !validHistoryReference(value.historyRef)) { return false; }
  if (value.contextMessages !== undefined && !validContextMessages(value.contextMessages)) { return false; }
  if (value.commandWarnings !== undefined && (!Number.isSafeInteger(value.commandWarnings) || (value.commandWarnings as number) < 0)) { return false; }
  if (['id', 'text', 'thinking'].some(key => value[key] !== undefined && typeof value[key] !== 'string')) { return false; }
  if (['steps', 'rows', 'attachments', 'artifacts', 'references'].some(key => !optionalRecords(value[key]))) { return false; }
  if (value.plan !== undefined && (!record(value.plan) || !Array.isArray(value.plan.steps)
    || !value.plan.steps.every(record) || !optionalRecords(value.plan.attempts))) { return false; }
  return true;
}

function validSession(value: unknown): value is Session {
  if (!record(value) || typeof value.id !== 'string' || !value.id.trim()) { return false; }
  if (['title', 'model', 'time', 'meta'].some(key => typeof value[key] !== 'string')) { return false; }
  if (!['run', 'done', 'pending', 'err'].includes(value.status as string)) { return false; }
  if (!Array.isArray(value.badge) || value.badge.length !== 2 || !value.badge.every(item => typeof item === 'string')) { return false; }
  if (value.messages !== undefined && (!Array.isArray(value.messages) || !value.messages.every(validMessage))) { return false; }
  if (!optionalRecords(value.files)) { return false; }
  return value.chips === undefined || (Array.isArray(value.chips) && value.chips.every(item => typeof item === 'string'));
}

export function parseStartupSessions(raw: string | null): { work: Session[]; code: Session[] } | null {
  if (raw === null) { return null; }
  let saved: unknown;
  try { saved = JSON.parse(raw); }
  catch { throw new SessionStartupFormatError(); }
  if (!record(saved) || !['work', 'code'].some(key => key in saved)
    || Object.keys(saved).some(key => !['work', 'code', 'historyStore'].includes(key))
    || saved.historyStore !== undefined && (!record(saved.historyStore) || typeof saved.historyStore.revision !== 'string'
      || !/^[a-f0-9]{64}$/.test(saved.historyStore.revision))) {
    throw new SessionStartupFormatError();
  }
  const parsed = { work: [] as Session[], code: [] as Session[] };
  for (const mode of ['work', 'code'] as const) {
    const sessions = saved[mode];
    if (sessions === undefined) { continue; }
    if (!Array.isArray(sessions) || !sessions.every(validSession)
      || new Set(sessions.map(session => session.id)).size !== sessions.length) { throw new SessionStartupFormatError(); }
    parsed[mode] = sessions;
  }
  rememberHistoryRevision(saved);
  return parsed;
}

export function captureSessionStartup<Value>(read: () => Value): SessionStartupResult<Value> {
  try { return { status: 'ready', value: read() }; }
  catch (error) { return { status: 'failed', reason: error instanceof SessionStartupFormatError ? 'corrupt' : 'read' }; }
}

export function readSessionStartup<Value>(read: () => Promise<Value>, timeoutMs = SESSION_STARTUP_TIMEOUT_MS): Promise<SessionStartupResult<Value>> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ status: 'failed', reason: 'timeout' }), timeoutMs);
    Promise.resolve().then(read).then(value => resolve({ status: 'ready', value }), error => {
      resolve({ status: 'failed', reason: error instanceof SessionStartupFormatError ? 'corrupt' : 'read' });
    }).finally(() => clearTimeout(timer));
  });
}

export async function readStartupSnapshot(options: {
  read: (key: string) => Promise<unknown>;
  fallback: (key: string) => string | null;
}): Promise<StartupSnapshot> {
  const read = async (key: string): Promise<string | null> => {
    const saved = await options.read(key);
    if (typeof saved === 'string') { return saved; }
    if (saved !== null) { throw new SessionStartupFormatError(); }
    const migrated = await options.read(`codeghost.kv-migrated.${key.slice('codeghost.'.length)}`);
    return migrated == null ? options.fallback(key) : null;
  };
  const [sessions, prefs, processRegistry] = await Promise.all([
    read('codeghost.sessions'), read('codeghost.prefs.v1'), read('codeghost.process-registry.v1'),
  ]);
  return { sessions, prefs, processRegistry };
}
