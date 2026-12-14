import { profileStorageScope } from './profileStorage';

export type MemoryListMutation<T, R> =
  | { write: false; result: R }
  | { write: true; entries: T[]; result: R };

export type MemoryListCasResult<T, R> =
  | { ok: true; entries: T[]; result: R }
  | { ok: false; reason: 'invalid' | 'retry-exhausted' | 'storage-error'; entries: T[]; message: string };

export class InvalidMemoryListError extends Error {}

export function rebaseDraftOnLatest<T extends object, K extends keyof T>(draft: T, base: T, latest: T, fields: readonly K[]): T {
  const rebased = { ...latest };
  for (const field of fields) if (draft[field] !== base[field]) rebased[field] = draft[field];
  return rebased;
}

export async function mutateMemoryList<T, R>(
  key: string,
  parse: (raw: string | null) => T[],
  mutate: (entries: T[]) => MemoryListMutation<T, R>,
  retries = 4,
): Promise<MemoryListCasResult<T, R>> {
  let lastEntries: T[] = [];
  const storage = profileStorageScope(key);
  let currentRaw: string | null;
  try {
    currentRaw = await storage.read();
  } catch (error) {
    return { ok: false, reason: 'storage-error', entries: lastEntries, message: error instanceof Error ? error.message : '无法读取记忆存储' };
  }

  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      lastEntries = parse(currentRaw);
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof InvalidMemoryListError ? 'invalid' : 'storage-error',
        entries: lastEntries,
        message: error instanceof Error ? error.message : '记忆存储格式无效',
      };
    }

    const change = mutate(lastEntries);
    if (!change.write) return { ok: true, entries: lastEntries, result: change.result };
    try {
      const exchanged = await storage.exchange(currentRaw, JSON.stringify(change.entries));
      if (exchanged.swapped) return { ok: true, entries: change.entries, result: change.result };
      currentRaw = exchanged.currentValue;
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof InvalidMemoryListError ? 'invalid' : 'storage-error',
        entries: lastEntries,
        message: error instanceof Error ? error.message : '无法保存记忆',
      };
    }
  }
  try { lastEntries = parse(currentRaw); } catch { /* Preserve the last valid snapshot for the caller. */ }
  return { ok: false, reason: 'retry-exhausted', entries: lastEntries, message: '记忆被其他写入持续更新，请重试' };
}
