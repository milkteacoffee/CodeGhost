import { persistentStorage, readPersistentItem, compareExchangePersistentItem, compareExchangePersistentSnapshot } from './persistentKv';
import { isTauri } from './keyring';
import { InvalidMemoryListError, mutateMemoryList } from './memoryListCas';
import { projectMemoryWorkspaceKey } from './projectMemory';
import { redactCredentialText } from './credentialRedaction';
import { messageMemoryRecords } from './sessionMemory';
import type { Message } from '../data/types';

export const DAILY_MEMORY_KEY = 'codeghost.daily-memory.v1';
export const DAILY_MEMORY_PREF_KEY = 'codeghost.daily-memory-enabled.v1';
export const DAILY_MEMORY_LIMIT = 240;
export const DAILY_MEMORY_DAYS = 7;
export const DAILY_MEMORY_CHARS = 1600;

export interface DailyMemory {
  id: string;
  sessionId: string;
  workspace: string;
  day: string;
  updatedAt: string;
  text: string;
}

export function localMemoryDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function dailyMemoryEnabled(): boolean {
  const stored = persistentStorage.getItem(DAILY_MEMORY_PREF_KEY);
  return stored === null || stored === 'true';
}

export async function setDailyMemoryEnabled(enabled: boolean): Promise<void> {
  const expected = await readPersistentItem(DAILY_MEMORY_PREF_KEY);
  const result = await compareExchangePersistentItem(DAILY_MEMORY_PREF_KEY, expected, String(enabled));
  if (!result.swapped) { throw new Error('记忆设置已变化，请刷新后重试'); }
}

function parseDaily(raw: string | null): DailyMemory[] {
  let entries: unknown;
  try { entries = raw === null ? [] : JSON.parse(raw); }
  catch { throw new InvalidMemoryListError('单日记忆损坏，原记录已保留，未自动覆盖'); }
  if (!Array.isArray(entries) || entries.length > DAILY_MEMORY_LIMIT) {
    throw new InvalidMemoryListError('单日记忆列表格式或数量无效');
  }
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || entry.id.length > 240
      || typeof entry.sessionId !== 'string' || entry.sessionId.length > 120
      || !/^ws-[a-f0-9]{8}$/.test(entry.workspace) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.day)
      || typeof entry.updatedAt !== 'string' || !Number.isFinite(Date.parse(entry.updatedAt))
      || typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > DAILY_MEMORY_CHARS) {
      throw new InvalidMemoryListError('单日记忆条目无效，原记录已保留');
    }
  }
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) {
    throw new InvalidMemoryListError('单日记忆标识重复，原记录已保留');
  }
  return entries;
}

export async function readDailyMemories(workspacePath: string): Promise<DailyMemory[]> {
  const workspace = projectMemoryWorkspaceKey(workspacePath);
  return parseDaily(await readPersistentItem(DAILY_MEMORY_KEY)).filter(entry => entry.workspace === workspace);
}

export function listDailyMemories(workspacePath: string): DailyMemory[] {
  return parseDaily(persistentStorage.getItem(DAILY_MEMORY_KEY))
    .filter(entry => entry.workspace === projectMemoryWorkspaceKey(workspacePath));
}

function excerptDaily(text: string, limit: number): string {
  const clean = redactCredentialText(text).trim();
  if (clean.length <= limit) { return clean; }
  const notice = '\n[中间内容省略，不能视为已完成或不存在]\n';
  const share = Math.floor((limit - notice.length) / 2);
  return clean.slice(0, share) + notice + clean.slice(-share);
}

export async function captureDailyMemory(input: {
  id: string; sessionId: string; workspacePath: string; request: string;
  outcome: string; records?: string[]; message?: Message; now?: Date;
}): Promise<void> {
  if (!input.workspacePath.trim() || !input.request.trim()) { return; }
  if (input.id.length > 240 || input.sessionId.length > 120) { throw new Error('记忆来源标识超长'); }
  const now = input.now ?? new Date();
  const entry: DailyMemory = {
    id: input.id, sessionId: input.sessionId, workspace: projectMemoryWorkspaceKey(input.workspacePath),
    day: localMemoryDay(now), updatedAt: now.toISOString(),
    text: `用户：${excerptDaily(input.request, 650)}\n状态：${excerptDaily(input.outcome, 150)}\n`
      + excerptDaily((input.records ?? (input.message ? messageMemoryRecords(input.message) : [])).join('\n'), 750),
  };
  await commitDailyMemory(entry, now);
}

async function commitDailyMemory(entry: DailyMemory, now: Date): Promise<void> {
  const oldest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAILY_MEMORY_DAYS + 1);
  for (let attempt = 0; attempt < 4; attempt++) {
    const preference = await readPersistentItem(DAILY_MEMORY_PREF_KEY);
    if (preference !== null && preference !== 'true') { return; }
    const expected = await readPersistentItem(DAILY_MEMORY_KEY);
    const entries = parseDaily(expected);
    const next = entries.filter(item => item.id !== entry.id && item.day >= localMemoryDay(oldest));
    next.push(entry);
    next.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id));
    const value = JSON.stringify(next.slice(-DAILY_MEMORY_LIMIT));
    const exchanged = isTauri()
      ? await compareExchangePersistentSnapshot(DAILY_MEMORY_KEY, expected, value,
        [{ key: DAILY_MEMORY_PREF_KEY, expected: preference }])
      : await compareExchangePersistentItem(DAILY_MEMORY_KEY, expected, value);
    if (exchanged.swapped) { return; }
  }
  throw new Error('单日记忆被持续更新，请重试');
}

export async function deleteDailyMemory(expected: DailyMemory): Promise<void> {
  const result = await mutateMemoryList(DAILY_MEMORY_KEY, parseDaily, entries => {
    const latest = entries.find(entry => entry.id === expected.id);
    if (!latest || JSON.stringify(latest) !== JSON.stringify(expected)) {
      return { write: false, result: false };
    }
    return { write: true, entries: entries.filter(entry => entry.id !== expected.id), result: true };
  });
  if (!result.ok) { throw new Error(result.message); }
  if (!result.result) { throw new Error('该记忆已变化，请刷新后再删除'); }
}
