import { useEffect, useRef, useState } from 'react';
import type { RunActivity } from '../api/agentActivity';
import { addCompanionProject, addCompanionWork, companionProjectSignature, companionWorking, readCompanionAppearance, saveCompanionAppearance } from '../data/companionAppearance';

const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
};

export function useCompanionAppearance(activity: RunActivity | undefined, projectPath: string, visible: boolean) {
  const [appearance, setAppearance] = useState(() => readCompanionAppearance(storage));
  const [storageError, setStorageError] = useState(false);
  const latest = useRef(appearance);
  latest.current = appearance;
  const working = Boolean(activity && !activity.ended && companionWorking(activity.phase) && visible);
  useEffect(() => { setStorageError(!saveCompanionAppearance(storage, appearance)); }, [appearance]);
  useEffect(() => {
    const refresh = () => {
      const next = readCompanionAppearance(storage);
      latest.current = next;
      setAppearance(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    window.addEventListener('codeghost:companion-appearance', refresh);
    window.addEventListener('storage', refresh);
    return () => { window.removeEventListener('codeghost:companion-appearance', refresh); window.removeEventListener('storage', refresh); };
  }, []);
  useEffect(() => {
    if (!working) return;
    let last = Date.now();
    const flush = () => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;
      const next = addCompanionWork(latest.current, elapsed);
      latest.current = next;
      setStorageError(!saveCompanionAppearance(storage, next));
      setAppearance(next);
    };
    const interval = window.setInterval(flush, 30000);
    window.addEventListener('pagehide', flush);
    return () => { window.clearInterval(interval); window.removeEventListener('pagehide', flush); flush(); };
  }, [working, activity?.runId, activity?.startedAt]);
  useEffect(() => {
    if (!working || !projectPath) return;
    let cancelled = false;
    void companionProjectSignature(projectPath).then(signature => {
      if (!cancelled) setAppearance(previous => addCompanionProject(previous, signature));
    }).catch(() => setStorageError(true));
    return () => { cancelled = true; };
  }, [working, projectPath]);
  return { appearance, setAppearance, storageError };
}
