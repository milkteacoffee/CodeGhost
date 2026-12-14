import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../store/store';
import { BackgroundManager } from '../components/BackgroundManager';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { IconSprite } from '../components/Icons';
import { liveProcessHandle, refreshLiveProcesses, startProcess } from '../api/processes';
import { hydratePersistentKv } from '../api/persistentKv';
import type { RunActivity } from '../api/agentActivity';
import '../design.css';

await hydratePersistentKv();
const host = document.createElement('div');
host.id = 'app'; host.dataset.theme = 'dark'; document.body.append(host);
export function Fixture() {
  const [activity, setActivity] = useState<RunActivity>();
  useEffect(() => {
    Object.assign(window, { __serviceFixture: {
      refresh: refreshLiveProcesses,
      start: async () => {
        const snapshot = await startProcess('node', ['dev-server.mjs'], 'D:/service', false, undefined, undefined, 'D:/service');
        setActivity({ runId: 1, workspacePath: 'D:/service', ended: true, startedAt: 100, updatedAt: 200,
          phase: 'done', detail: '自测', failedTools: 0, blockedTools: 0, omittedEntries: 0,
          entries: [{ id: 1, kind: 'tool', phase: 'running', label: '启动后台进程', tool: 'start_process', status: 'completed',
            startedAt: 100, finishedAt: 200, processHandle: liveProcessHandle(snapshot.id) }] });
        return snapshot.id;
      },
      history: () => setActivity(previous => previous ? { ...previous, entries: previous.entries.map(entry => ({ ...entry, processHandle: undefined })) } : undefined),
      entry: (kind: 'phase' | 'tool' | 'subagent') => setActivity(previous => previous ? { ...previous,
        entries: previous.entries.map(entry => ({ ...entry, kind, tool: 'process_status' })) } : undefined),
    } });
    return () => { Reflect.deleteProperty(window, '__serviceFixture'); };
  }, []);
  return <><IconSprite /><header className="topbar"><BackgroundManager /></header><main style={{ padding: 24 }}>
    <textarea aria-label="工作草稿" defaultValue="不中断当前对话" />
    {activity && <DevelopmentActivity activity={activity} embedded />}
  </main></>;
}
createRoot(host).render(<AppProvider><Fixture /></AppProvider>);
