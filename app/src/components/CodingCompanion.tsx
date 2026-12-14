import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { agentActivities } from '../api/agentActivity';
import { readCompanionMemory, recordCompanionRun, saveCompanionMemory, touchCompanionMemory } from '../data/companionRelationship';
import { companionGrowth } from '../data/companionAppearance';
import { desktopPetAction, useDesktopPetBridge } from './DesktopCompanion';
import { CompanionDock } from './CompanionDock';
import { usePersonalization } from './usePersonalization';
import { useCompanionAppearance } from './useCompanionAppearance';
import type { Personalization } from '../api/personalization';
import './coding-companion.css';
import './codeghost-sprite.css';

interface CodingCompanionProps { sessionKey: string; dockHidden?: boolean; theme?: string; projectPath?: string; onSettings?: () => void }

/** 停用时卸载任务观察、动画和陪伴请求，同时关闭单独的桌面精灵。 */
export const CodingCompanion = memo(function CodingCompanion(props: CodingCompanionProps) {
  const settings = usePersonalization();
  useEffect(() => {
    if (!settings.enabled && isTauri()) { void desktopPetAction('close').catch(() => { /* 桌面窗口可能尚未打开。 */ }); }
  }, [settings.enabled]);
  return settings.enabled ? <CompanionRuntime {...props} settings={settings} /> : null;
});

/** 状态来自现有任务回执，外观和成长沿用旧本机记录。 */
const CompanionRuntime = memo(function CompanionRuntime({ sessionKey, theme = 'dark', projectPath = '', onSettings, settings }:
  CodingCompanionProps & { settings: Personalization }) {
  const snapshot = useCallback(() => agentActivities.get(sessionKey), [sessionKey]);
  const activity = useSyncExternalStore(agentActivities.subscribe, snapshot, snapshot);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const observed = useRef('');
  const [memory, setMemory] = useState(() => touchCompanionMemory(readCompanionMemory(localStorage)));
  const { appearance } = useCompanionAppearance(activity, projectPath, visible);
  const growth = companionGrowth(appearance, memory.completedRuns);
  const phase = activity?.phase === 'done' && (activity.failedTools > 0 || activity.blockedTools > 0) ? 'attention' : activity?.phase ?? 'idle';
  const run = activity ? `${sessionKey}:${activity.runId}:${activity.startedAt}` : '';
  useEffect(() => {
    const refresh = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const refresh = () => setReduced(query.matches);
    query.addEventListener('change', refresh);
    return () => query.removeEventListener('change', refresh);
  }, []);
  useEffect(() => {
    if (!activity?.ended) { observed.current = run; return; }
    if (run !== observed.current || !run) { return; }
    observed.current = '';
    const next = recordCompanionRun(readCompanionMemory(localStorage), `${activity.runId}:${activity.startedAt}`, phase, activity.updatedAt);
    if (saveCompanionMemory(localStorage, next)) { queueMicrotask(() => setMemory(next)); }
  }, [run, activity?.ended, activity?.runId, activity?.startedAt, activity?.updatedAt, phase]);
  useDesktopPetBridge({ name: settings.name, phase, theme, motion: settings.animation && !reduced, character: appearance.character,
    accessory: appearance.accessory, growth: growth.stage, reaction: phase === 'done' ? 'celebrate' : 'none' });
  return <CompanionDock key={sessionKey} settings={settings} sessionKey={sessionKey} phase={phase} appearance={appearance}
    growth={growth.stage} motion={settings.animation && visible && !reduced} onSettings={onSettings ?? (() => undefined)} />;
});
