import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { ModalModels } from '../components/ModalModels';
import { ModelPanel } from '../components/ModelPanel';
import { IconSprite } from '../components/Icons';
import { flushPersistentKv, hydratePersistentKv, persistentStorage, retryPersistentKv } from '../api/persistentKv';
import { getModelRoutingConfig, getProviderOverride, saveModelRoutingConfig, saveProviderOverride } from '../api/providerConfig';
import '../design.css';

await hydratePersistentKv();
export function Fixture() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mmProvider: 'oneapi-fixture-station', providerId: 'oneapi-fixture-station',
      model: 'shared-model', modelSelectionExplicit: true, modalModels: true } });
    setReady(true);
  }, [dispatch]);
  useEffect(() => {
  Object.assign(window, { __multiView: { state: () => state, set: (payload: object) => dispatch({ type: 'SET', payload }),
    config: getProviderOverride, routing: getModelRoutingConfig, saveRouting: saveModelRoutingConfig,
    saveProvider: saveProviderOverride, flush: flushPersistentKv, retry: retryPersistentKv,
    rawConfig: () => persistentStorage.getItem('codeghost.provider-config.v1') } });
  }, [state, dispatch]);
  return <><IconSprite /><main style={{ padding: 24 }}>
    <h1>多密钥分组 · 隔离合成验证</h1>
    <output id="selection" data-provider={state.providerId}>{state.model}</output>
    <button onClick={() => dispatch({ type: 'SET', payload: { modalModels: true, modelPanelOpen: false } })}>打开模型中心</button>
    <button onClick={() => dispatch({ type: 'SET', payload: { modalModels: false, modelPanelOpen: true } })}>打开模型列表</button>
    {ready && state.modalModels && <ModalModels />}
    {ready && state.modelPanelOpen && <ModelPanel />}
  </main></>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
