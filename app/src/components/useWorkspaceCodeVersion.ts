import { useCallback, useSyncExternalStore } from 'react';
import { readWorkspaceCodeVersion, type WorkspaceCodeVersion } from '../api/workspaceVersion';

interface VersionState { version?: WorkspaceCodeVersion; error?: string; checking?: boolean }
const empty: VersionState = {};
interface Resource { state: VersionState; listeners: Set<() => void>; stop?: () => void }
const resources = new Map<string, Resource>();

/** One lightweight native poll per visible workspace, shared by all result badges. */
export function useWorkspaceCodeVersion(path = ''): VersionState {
  const resource = path ? resources.get(path) ?? (() => {
    const item: Resource = { state: { checking: true }, listeners: new Set() };
    resources.set(path, item); return item;
  })() : undefined;
  const subscribe = useCallback((listener: () => void) => {
    if (!resource) return () => undefined;
    // 同路径新视图可能已在旧订阅清理前取得此资源；订阅时补回登记，避免每次渲染再建资源。
    if (!resources.has(path)) resources.set(path, resource);
    resource.listeners.add(listener);
    if (!resource.stop) {
      let active = true, pending = false;
      const emit = (value: VersionState) => { resource.state = value; resource.listeners.forEach(fn => fn()); };
      const refresh = async () => {
        if (pending || document.visibilityState === 'hidden') return;
        pending = true;
        try { const version = await readWorkspaceCodeVersion(path); if (active) emit({ version }); }
        catch { if (active) emit({ error: '无法完整核对代码范围，旧验证不能作为当前有效证据。' }); }
        finally { pending = false; }
      };
      const focus = () => { emit({ checking: true }); void refresh(); };
      const timer = window.setInterval(() => void refresh(), 2500);
      window.addEventListener('focus', focus);
      document.addEventListener('visibilitychange', focus);
      void refresh();
      resource.stop = () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); resource.stop = undefined; };
    }
    return () => { resource.listeners.delete(listener); if (!resource.listeners.size) {
      resource.stop?.();
      if (resources.get(path) === resource) resources.delete(path);
    } };
  }, [path, resource]);
  return useSyncExternalStore(subscribe, () => resource?.state ?? empty, () => empty);
}
