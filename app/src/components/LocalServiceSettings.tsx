import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Settings2 } from 'lucide-react';
import { LOCAL_MODEL_SERVICES, isLocalServiceModel, localModelBaseUrl } from '../api/localModelServices';
import { getProviderOverride, saveProviderOverride, resetProviderFailure } from '../api/providerConfig';
import { getApiKey, setApiKey } from '../api/keyring';
import { prepareModelCatalog, requestModelCatalog } from '../api/modelCatalogDiscovery';
import { flushPersistentKv } from '../api/persistentKv';
import { useAppDispatch, useAppState } from '../store/store';
import { Button } from './ui/Button';
import { SettingRow } from './SettingRow';
import { ActionButton } from './ActionTooltip';
import { ModelSettingsDrawer } from './ModelSettingsDrawer';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave, type SaveLeaveGuard } from './useAutoSave';

/** 通用 OpenAI 兼容服务；模型生命周期由对应本地服务管理。 */
export function LocalServiceSettings({ providerId, onBusy, onBeforeLeave }: { providerId: string; onBusy: (busy: boolean) => void; onBeforeLeave?: SaveLeaveGuard }) {
  const service = LOCAL_MODEL_SERVICES.find(item => item.id === providerId)!;
  const state = useAppState(['providerId', 'model', 'sending']);
  const dispatch = useAppDispatch();
  const [saved, setSaved] = useState(() => getProviderOverride(providerId));
  const [address, setAddress] = useState(saved.baseUrl || service.baseUrl);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [editing, setEditing] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const revision = useRef(0);
  const busyCallback = useRef(onBusy);
  useEffect(() => { busyCallback.current = onBusy; }, [onBusy]);
  const autoSave = useAutoSave(MODEL_AUTO_SAVE_DELAY_MS, onBeforeLeave);
  const base = localModelBaseUrl(providerId, address);
  const models = saved.models ?? [];
  const persist = async (patch: Parameters<typeof saveProviderOverride>[1]) => {
    saveProviderOverride(providerId, patch); await flushPersistentKv(); setSaved(getProviderOverride(providerId));
  };
  useEffect(() => () => { revision.current++; busyCallback.current(false); }, []);
  const saveAddress = (value: string) => {
    setAddress(value); setNotice('');
    autoSave.schedule('address:' + value, async () => {
      const next = localModelBaseUrl(providerId, value);
      if (!next) throw new Error('请输入本机回环地址，例如 http://127.0.0.1:1234/v1。');
      await persist({ baseUrl: next, protocol: 'openai' });
    }, 'address');
  };
  const saveKey = (next: string) => {
    setKey(next);
    autoSave.schedule('key:' + next, async () => {
      if (!next) return;
      await setApiKey(providerId, next); await persist({ localAuth: true }); setKey(current => current === next ? '' : current);
    }, 'key');
  };
  const refresh = async () => {
    if (busy || !base) return;
    const token = ++revision.current; setBusy(true); onBusy(true); setNotice('');
    try {
      if (!await autoSave.flush()) throw new Error('请先重试保存连接设置。');
      if (revision.current !== token) return;
      const apiKey = key || await getApiKey(providerId);
      if (revision.current !== token) return;
      const prepared = prepareModelCatalog({ providerId, apiKey, baseUrl: base, protocol: 'openai', headers: {} });
      if (!prepared.ready) throw new Error(prepared.message);
      const catalog = await requestModelCatalog(prepared.request);
      if (revision.current !== token) return;
      const listed = catalog.filter(item => isLocalServiceModel(providerId, item.id));
      if (!listed.length) throw new Error('服务未返回可用模型。请先在本地服务中加载模型，或手动填写模型 ID。');
      if (key) { await setApiKey(providerId, key); }
      await persist({ enabled: true, baseUrl: base, protocol: 'openai', ...(key ? { localAuth: true } : {}),
        models: listed.map(item => item.id), catalogCapabilities: Object.fromEntries(listed.map(item => [item.id, item.capabilities])) });
      resetProviderFailure(providerId); setNotice(`已连接 ${service.name}，发现 ${listed.length} 个模型。`);
    } catch (error) {
      if (revision.current === token) setNotice(error instanceof Error ? error.message : '本地服务连接失败，请检查地址和服务状态。');
    } finally {
      if (revision.current === token) { setBusy(false); onBusy(false); }
    }
  };
  return <section className="local-service-settings" aria-label={service.name + ' 本地服务'}>
    <div className="settings-section-head"><h3>{service.name}</h3><AutoSaveIndicator status={autoSave.status} error={autoSave.error} />
      {autoSave.status === 'error' && <Button onClick={() => void autoSave.retry()}>重试保存</Button>}</div>
    <SettingRow title="服务地址" description="本机 OpenAI 兼容接口，端口以服务设置为准">
      <input aria-label="本地服务地址" value={address} disabled={busy} placeholder={service.baseUrl || 'http://127.0.0.1:端口/v1'}
        onChange={event => saveAddress(event.target.value)} spellCheck={false} />
    </SettingRow>
    <SettingRow title="API Key（可选）" description={saved.localAuth ? '已保存密钥；留空保留原值' : '未启用鉴权的本机服务可留空'}>
      <input aria-label="本地服务 API Key" type="password" autoComplete="new-password" value={key} onChange={event => saveKey(event.target.value)} />
      {saved.localAuth && <Button onClick={() => {
        autoSave.schedule('clear-key', async () => { await setApiKey(providerId, ''); await persist({ localAuth: false }); }, 'key');
      }}>清除密钥</Button>}
    </SettingRow>
    <div className="settings-card-actions"><Button disabled={busy || !base} onClick={() => void refresh()}><RefreshCw size={14} />连接并刷新模型</Button>
      {busy && <Button onClick={() => { revision.current++; setBusy(false); onBusy(false); setNotice('已取消等待。'); }}>取消等待</Button>}</div>
    {notice && <p className="hint" role="status">{notice}</p>}
    <form className="local-service-add" onSubmit={event => {
      event.preventDefault(); const id = model.trim();
      if (!base || !isLocalServiceModel(providerId, id)) { setNotice('请填写有效的本地地址与模型 ID。'); return; }
      autoSave.schedule('model:' + id, async () => { await persist({ enabled: true, baseUrl: base, protocol: 'openai',
        models: [...new Set([...(getProviderOverride(providerId).models ?? []), id])] }); setModel(''); }, 'models');
    }}><input aria-label="本地模型 ID" placeholder="服务不提供目录？手动填写模型 ID" value={model} onChange={event => setModel(event.target.value)} />
      <Button type="submit" disabled={!model.trim() || !base || busy}>添加模型</Button></form>
    {models.map(id => <SettingRow key={id} title={id} description={<ModelCapabilityBadges value={modelCapabilityPresentation(id, saved.modelCapabilities?.[id], saved.catalogCapabilities?.[id])} />}>
      <Button disabled={state.sending || busy || !base} onClick={async () => {
        try {
          if (!await autoSave.flush()) return;
          await persist({ enabled: true, baseUrl: base });
          dispatch({ type: 'SET', payload: { providerId, model: id, modelSelectionExplicit: true } });
        } catch { setNotice('模型选择未保存，请重试。'); }
      }}>{state.providerId === providerId && state.model === id ? '当前模型' : '使用模型'}</Button>
      <ActionButton aria-label={'配置 ' + id} onClick={() => setEditing(id)}><Settings2 size={14} /></ActionButton>
    </SettingRow>)}
    {!models.length && <p className="hint">先启动本地服务，再刷新模型或手动添加。模型下载与加载在对应服务中完成。</p>}
    {editing && <ModelSettingsDrawer model={editing} providerId={providerId} providerName={service.name} protocol="openai" baseUrl={base}
      capabilities={saved.modelCapabilities ?? {}} catalog={saved.catalogCapabilities ?? {}} endpoints={[]} generation={{}} local
      onCapabilitiesChange={next => { setSaved(current => ({ ...current, modelCapabilities: next }));
        autoSave.schedule('capabilities:' + JSON.stringify(next), () => persist({ modelCapabilities: next }), 'capabilities'); }}
      onGenerationChange={() => {}} onBeforeLeave={guard => autoSave.register('drawer', guard)}
      onClose={() => { void autoSave.flush().then(saved => { if (saved) setEditing(''); }); }}
      status={<AutoSaveIndicator status={autoSave.status} error={autoSave.error} />} />}
  </section>;
}
