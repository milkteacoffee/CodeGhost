import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { BackgroundManager } from '../components/BackgroundManager';
import { AboutUpdate } from '../components/AboutUpdate';
import { UpdateNotice } from '../components/UpdateNotice';
import { IconSprite } from '../components/Icons';
import { backgroundWork, type BackgroundWork } from '../api/backgroundWork';
import { appUpdate } from '../api/appUpdate';
import { startProcess, refreshLiveProcesses } from '../api/processes';
import { hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import '../design.css';

await hydratePersistentKv();
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'background-session', title: '原会话',
  status: 'done', badge: ['done', '已完成'], messages: [], files: [], chips: [], model: '', time: '', meta: '', workspacePath: 'D:/fixture' }] }));
const host = document.createElement('div');
host.id = 'app'; host.dataset.theme = 'dark'; document.body.append(host);

export function Fixture() {
  const dispatch = useAppDispatch();
  useEffect(() => {
    const finishes = new Map<string, () => void>();
    Object.assign(window, { __backgroundView: {
      ready: async () => { await appUpdate.check(); await appUpdate.download(); },
      snapshot: appUpdate.getSnapshot,
      refresh: refreshLiveProcesses,
      work: (kind: BackgroundWork['kind'], title: string, sessionId = 'background-session', workspacePath = 'D:/fixture') => {
        const finish = backgroundWork.begin({ kind, title, workspacePath, sessionId, mode: 'work' }, () => {
          const mock = Reflect.get(window, '__backgroundMock');
          mock.taskStops++;
          if (mock.failTaskStop) { throw new Error('模拟任务停止失败'); }
        });
        const id = backgroundWork.getSnapshot().work.at(-1)!.id;
        finishes.set(id, finish); return id;
      },
      finish: (id: string) => { finishes.get(id)?.(); finishes.delete(id); },
      start: (pty = false) => startProcess('node', ['server.mjs'], 'D:/fixture', pty, 24, 80, 'D:/fixture'),
      startCommand: (command: string, args: string[], workspace = 'D:/fixture') => startProcess(command, args, workspace, false, 24, 80, workspace),
      idle: () => backgroundWork.getSnapshot(),
    } });
    dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'background-session', patch: { status: 'run' } } });
    dispatch({ type: 'SET', payload: { sending: true } });
    return () => { finishes.forEach(finish => finish()); Reflect.deleteProperty(window, '__backgroundView'); };
  }, [dispatch]);
  return <><IconSprite /><header className="topbar"><UpdateNotice /><BackgroundManager /></header>
    <main style={{ padding: 24, maxWidth: 1000, margin: 'auto' }}><textarea aria-label="工作输入" defaultValue="当前工作草稿" /><AboutUpdate /></main></>;
}
createRoot(host).render(<AppProvider><Fixture /></AppProvider>);
