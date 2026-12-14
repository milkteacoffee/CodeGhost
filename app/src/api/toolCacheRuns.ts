import type { CacheStats } from './toolResultCache';

export interface ToolCacheRun { id: number; enabled: boolean; directoryEnabled: boolean; freshEnabled: boolean; ended: boolean; stats: Readonly<CacheStats> }
export interface ToolCacheRunSnapshot { runs: readonly ToolCacheRun[]; omittedRuns: number }
export function cacheRunSummary(snapshot: ToolCacheRunSnapshot) {
  return snapshot.runs.reduce((total, run) => ({ runs: total.runs + 1, active: total.active + (run.ended ? 0 : 1),
    hits: total.hits + run.stats.hits, misses: total.misses + run.stats.misses,
    invalidations: total.invalidations + run.stats.invalidations, references: total.references + run.stats.references,
    avoidedChars: total.avoidedChars + run.stats.avoidedChars,
    freshChecks: total.freshChecks + run.stats.freshChecks, freshMatches: total.freshMatches + run.stats.freshMatches,
    executionHits: total.executionHits + (run.stats.executionHits ?? 0),
    directoryFallbacks: total.directoryFallbacks + (run.stats.directoryFallbacks ?? 0),
    entries: total.entries + (run.ended ? 0 : run.stats.entries), bytes: total.bytes + (run.ended ? 0 : run.stats.bytes) }),
  { runs: 0, active: 0, hits: 0, misses: 0, invalidations: 0, references: 0, avoidedChars: 0, entries: 0, bytes: 0,
    freshChecks: 0, freshMatches: 0, directoryFallbacks: 0, executionHits: 0 });
}
export const MAX_TOOL_CACHE_RUNS = 32;
const emptyStats = (): CacheStats => ({ hits: 0, misses: 0, invalidations: 0, entries: 0, bytes: 0, references: 0, avoidedChars: 0, freshChecks: 0, freshMatches: 0 });
const copyStats = (stats: CacheStats): Readonly<CacheStats> => Object.freeze({ ...Object.fromEntries(Object.keys(emptyStats()).map(key => {
  const value = stats[key as keyof CacheStats];
  return [key, typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0];
})), ...Object.fromEntries(['directoryFallbacks', 'executionHits', 'executionFallbacks', 'identityProbes', 'identityEnumerations', 'dependencyCommands', 'unmeasuredIdentityProbes'].flatMap(key => {
  const value = stats[key as keyof CacheStats];
  return Number.isSafeInteger(value) && value! > 0 ? [[key, value]] : [];
})) } as unknown as CacheStats);

/** Current process only, bounded aggregate counters. Never file names, prompts, sessions or cached content. */
export function createToolCacheRunStore() {
  let snapshot: ToolCacheRunSnapshot = Object.freeze({ runs: Object.freeze([]), omittedRuns: 0 });
  const listeners = new Set<() => void>();
  let next = 0;
  const commit = (runs: ToolCacheRun[], omittedRuns = snapshot.omittedRuns) => {
    snapshot = Object.freeze({ runs: Object.freeze(runs), omittedRuns });
    for (const listener of listeners) { try { listener(); } catch { /* Observers cannot break task execution. */ } }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin(enabled: boolean, freshEnabled = false, directoryEnabled = false) {
      const id = ++next;
      const runs = [...snapshot.runs, Object.freeze({ id, enabled, directoryEnabled, freshEnabled, ended: false, stats: copyStats(emptyStats()) })];
      const omitted = Math.max(0, runs.length - MAX_TOOL_CACHE_RUNS);
      commit(runs.slice(-MAX_TOOL_CACHE_RUNS), snapshot.omittedRuns + omitted);
      let ended = false;
      const publish = (stats: CacheStats, finish: boolean) => {
        if (ended) return;
        ended = finish;
        const row = snapshot.runs.find(row => row.id === id);
        // Evicted runs never reappear or overwrite counters for a newer run.
        if (!row) return;
        commit(snapshot.runs.map(row => row.id === id ? Object.freeze({ ...row, ended: finish,
          stats: copyStats(finish ? { ...stats, entries: 0, bytes: 0 } : stats) }) : row));
      };
      return { enabled, directoryEnabled, freshEnabled, update: (stats: CacheStats) => publish(stats, false), finish: (stats: CacheStats) => publish(stats, true) };
    },
  };
}
export const toolCacheRuns = createToolCacheRunStore();
