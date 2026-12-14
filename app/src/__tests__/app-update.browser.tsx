import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ModalSettings } from '../components/Modals';
import { AppProvider, useAppDispatch } from '../store/store';
import { IconSprite } from '../components/Icons';
import { appUpdate } from '../api/appUpdate';
import { backgroundWork } from '../api/backgroundWork';
import { BackgroundManager } from '../components/BackgroundManager';
import { hydratePersistentKv, flushPersistentKv, updatePersistentItem } from '../api/persistentKv';
import '../design.css';

const host = document.createElement('div');
host.id = 'app'; host.dataset.theme = 'dark'; document.body.append(host);
export function Fixture() {
  const dispatch = useAppDispatch();
  useEffect(() => {
    let finish: (() => void) | undefined;
    Object.assign(window, { __updateView: {
      active: (active: boolean) => {
        finish?.(); finish = active ? backgroundWork.begin({ kind: 'conversation', title: '合成更新保护任务', workspacePath: 'D:/fixture' }, () => {}) : undefined;
        dispatch({ type: 'SET', payload: { sending: active } });
      },
      check: () => appUpdate.check(),
      discard: () => appUpdate.cancel(),
      snapshot: () => appUpdate.getSnapshot(),
      stageUnsaved: async () => {
        updatePersistentItem('codeghost.endpoint-stats.v1', value => String(Number(value ?? 0) + 1));
        try { await flushPersistentKv(); } catch { return; }
        throw new Error('夹具应保留未保存的原子操作');
      },
    } });
    return () => { finish?.(); Reflect.deleteProperty(window, '__updateView'); };
  }, [dispatch]);
  return <><IconSprite /><BackgroundManager /><ModalSettings /></>;
}
await hydratePersistentKv();
createRoot(host).render(<AppProvider><Fixture /></AppProvider>);
