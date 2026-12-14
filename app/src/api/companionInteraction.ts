import { agentActivities, type RunActivity } from './agentActivity';

/** 审批内的本地陪伴通道：只通知同会话精灵，不持有审批、模型或工具回调。 */
export function createCompanionInteractionStore(getActivity: (key: string) => RunActivity | undefined) {
  const listeners = new Set<{ key: string; notify: (runId: number) => void }>();
  return {
    subscribe(key: string, notify: (runId: number) => void) {
      const listener = { key, notify };
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    comfort(key: string, runId: number): boolean {
      const activity = getActivity(key);
      if (!activity || activity.ended || activity.phase !== 'waiting' || activity.runId !== runId) { return false; }
      let delivered = false;
      listeners.forEach(listener => {
        if (listener.key === key) { listener.notify(runId); delivered = true; }
      });
      return delivered;
    },
  };
}

export const companionInteractions = createCompanionInteractionStore(agentActivities.get);
