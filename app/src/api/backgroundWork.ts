import type { Mode } from '../data/types';

export interface BackgroundWork {
  id: string;
  kind: 'conversation' | 'generation' | 'scheduled' | 'process-start';
  title: string;
  workspacePath: string;
  mode?: Mode;
  sessionId?: string;
  startedAt: number;
  stopping: boolean;
}

export function createBackgroundWorkStore() {
  let snapshot: { work: readonly BackgroundWork[]; updating: boolean } = { work: [], updating: false };
  const controls = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  const publish = (work = snapshot.work, updating = snapshot.updating) => {
    snapshot = { work, updating };
    listeners.forEach(listener => listener());
  };
  const assertCanStart = () => {
    if (snapshot.updating) { throw new Error('正在准备更新重启，请稍后再启动任务'); }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    assertCanStart,
    begin(work: Omit<BackgroundWork, 'id' | 'startedAt' | 'stopping'>, stop: () => void) {
      assertCanStart();
      const id = crypto.randomUUID();
      controls.set(id, stop);
      publish([...snapshot.work, { ...work, id, startedAt: Date.now(), stopping: false }]);
      const finish = () => {
        if (controls.delete(id)) { publish(snapshot.work.filter(item => item.id !== id)); }
      };
      return Object.assign(finish, { update: (patch: Partial<Pick<BackgroundWork, 'title' | 'workspacePath' | 'sessionId'>>) => {
        if (controls.has(id)) { publish(snapshot.work.map(item => item.id === id ? { ...item, ...patch } : item)); }
      } });
    },
    stop(id: string) {
      const item = snapshot.work.find(work => work.id === id);
      const stop = controls.get(id);
      if (!item || !stop || item.stopping) { return; }
      publish(snapshot.work.map(work => work.id === id ? { ...work, stopping: true } : work));
      try { stop(); }
      catch (error) {
        publish(snapshot.work.map(work => work.id === id ? { ...work, stopping: false } : work));
        throw error;
      }
    },
    acquireUpdate() {
      assertCanStart();
      if (snapshot.work.length) { throw new Error('还有任务正在运行，请在后台运行中停止或等待完成'); }
      publish(snapshot.work, true);
      let released = false;
      return () => {
        if (!released) { released = true; publish(snapshot.work, false); }
      };
    },
  };
}

export const backgroundWork = createBackgroundWorkStore();
