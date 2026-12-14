import { TOOL_CACHE_MAX_BYTES, TOOL_CACHE_MAX_ENTRIES, TOOL_CACHE_TTL_MS } from './toolCacheLimits';
import type { ReadFileCacheSeed } from './toolResultCache';
import { discardObservationMemory } from './taskPObservationMemory';

export const MAX_IDLE_FILE_CACHE_SESSIONS = 8;
interface Slot { workspace: string; active: boolean; entries: readonly ReadFileCacheSeed[] }
const now = () => typeof performance === 'undefined' ? Date.now() : performance.now();

/** Idle observations only, process memory only. Active loops retain their own existing 4 MiB bound. */
export function createSessionFileCache(clock = now) {
  const slots = new Map<string, Slot>();
  const active = new Map<string, number>();
  const invalidators = new Set<() => void>();
  const listeners = new Set<() => void>();
  let snapshot: Readonly<{ sessions: number; entries: number; bytes: number }> = Object.freeze({ sessions: 0, entries: 0, bytes: 0 });
  const publish = () => {
    const idle = [...slots.values()].filter(slot => !slot.active);
    snapshot = Object.freeze({ sessions: idle.length, entries: idle.reduce((n, slot) => n + slot.entries.length, 0),
      bytes: idle.reduce((n, slot) => n + slot.entries.reduce((sum, entry) => sum + entry.bytes, 0), 0) });
    for (const listener of listeners) { try { listener(); } catch { /* Counters never affect execution. */ } }
  };
  const prune = () => {
    const time = clock();
    for (const [id, slot] of slots) if (!slot.active) {
      slot.entries = slot.entries.filter(entry => time >= entry.at && time - entry.at < TOOL_CACHE_TTL_MS);
      if (!slot.entries.length) slots.delete(id);
    }
  };
  const discard = (id?: string) => { if (id === undefined) slots.clear(); else slots.delete(id); discardObservationMemory(id); publish(); };
  // Commands/Hooks can affect any workspace: clear active generations before their side effects.
  const invalidate = (keep?: Slot) => {
    discardObservationMemory();
    for (const [id, slot] of slots) if (slot !== keep) slots.delete(id);
    for (const reset of invalidators) reset();
    publish();
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    discard,
    invalidate: () => invalidate(),
    begin(sessionId: string | undefined, workspace: string, enabled: boolean) {
      prune();
      if (!enabled) discard();
      const count = sessionId ? active.get(sessionId) ?? 0 : 0;
      if (sessionId) active.set(sessionId, count + 1);
      const previous = sessionId ? slots.get(sessionId) : undefined;
      const slot: Slot | undefined = enabled && sessionId && workspace && !count ? { workspace, active: true, entries: [] } : undefined;
      const entries = slot && previous?.workspace === workspace ? previous.entries : [];
      if (sessionId) { slots.delete(sessionId); if (slot) slots.set(sessionId, slot); }
      publish();
      let finished = false;
      let reset: (() => void) | undefined;
      return {
        entries,
        bindInvalidation(listener: () => void) { if (reset) invalidators.delete(reset); reset = listener; invalidators.add(listener); },
        invalidate() { invalidate(slot); },
        finish(next: readonly ReadFileCacheSeed[]) {
          if (finished) return;
          finished = true;
          if (reset) invalidators.delete(reset);
          if (sessionId) { const remaining = (active.get(sessionId) ?? 1) - 1; if (remaining) active.set(sessionId, remaining); else active.delete(sessionId); }
          if (sessionId && !next.length) discardObservationMemory(sessionId);
          if (!sessionId || !slot || slots.get(sessionId) !== slot) return;
          slots.delete(sessionId);
          if (next.length) { slot.active = false; slot.entries = next; slots.set(sessionId, slot); }
          prune(); publish();
          while (snapshot.sessions > MAX_IDLE_FILE_CACHE_SESSIONS || snapshot.entries > TOOL_CACHE_MAX_ENTRIES || snapshot.bytes > TOOL_CACHE_MAX_BYTES) {
            const oldest = [...slots].find(([, value]) => !value.active);
            if (!oldest) break;
            slots.delete(oldest[0]); publish();
          }
        },
      };
    },
  };
}
export const sessionFileCache = createSessionFileCache();
