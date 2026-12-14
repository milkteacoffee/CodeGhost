type Snapshot = { work?: Array<Record<string, unknown>>; code?: Array<Record<string, unknown>>; historyStore?: { revision: string } };
export const HISTORY_REBASED_EVENT = 'codeghost:history-rebased';
export interface HistoryRebaseNotice { previous: string; merged: string; rejected?: boolean }

function snapshot(raw: string): Snapshot {
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['work', 'code', 'historyStore'].includes(key))) throw new Error('历史快照无效');
  for (const mode of ['work', 'code'] as const) {
    if (value[mode] === undefined) continue;
    if (!Array.isArray(value[mode]) || value[mode].some((row: Record<string, unknown>) => !row || typeof row.id !== 'string' || !Array.isArray(row.messages))
      || new Set(value[mode].map((row: Record<string, unknown>) => row.id)).size !== value[mode].length) throw new Error('历史会话无效');
  }
  return value;
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item) ?? 'undefined';
}

/** 仅合并互不冲突的整会话变更；同会话双写、删除与修改冲突都不猜测胜者。 */
export function mergeHistorySnapshots(baseRaw: string, localRaw: string, remoteRaw: string): string | undefined {
  try {
    const base = snapshot(baseRaw), local = snapshot(localRaw), remote = snapshot(remoteRaw);
    const merged: Snapshot = { historyStore: remote.historyStore };
    for (const mode of ['work', 'code'] as const) {
      const index = (value: Snapshot) => new Map((value[mode] ?? []).map(row => [row.id, row]));
      const before = index(base), ours = index(local), theirs = index(remote);
      const rows: Array<Record<string, unknown>> = [];
      for (const id of new Set([...theirs.keys(), ...ours.keys(), ...before.keys()])) {
        const b = before.get(id), l = ours.get(id), r = theirs.get(id);
        const left = canonical(l), right = canonical(r), previous = canonical(b);
        if (left !== right && left !== previous && right !== previous) return undefined;
        const chosen = left === previous ? r : l;
        if (chosen) rows.push(chosen);
      }
      if (local[mode] || remote[mode] || base[mode]) merged[mode] = rows;
    }
    return JSON.stringify(merged);
  } catch { return undefined; }
}
