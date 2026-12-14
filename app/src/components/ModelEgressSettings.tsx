import { useEffect, useState } from 'react';
import { DATA_POLICY_CHANGED, modelEgressTransport, type ModelEgressPolicy, type ModelEgressTransport } from '../api/dataFlow';
import { SettingRow } from './SettingRow';
import { Switch } from './ui/Switch';

/** 唯一入口；保留旧存储值并以CAS提交，保存失败不显示虚假的成功状态。 */
export function ModelEgressSettings({ transport = modelEgressTransport }: { transport?: ModelEgressTransport }) {
  const [policy, setPolicy] = useState<ModelEgressPolicy>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true, reading = false;
    const reload = () => {
      if (reading) return; reading = true;
      void transport.load().then(value => { if (active) { setPolicy(value); setError(''); } })
        .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : '连接限制读取失败'); })
        .finally(() => { reading = false; });
    };
    reload(); window.addEventListener(DATA_POLICY_CHANGED, reload);
    return () => { active = false; window.removeEventListener(DATA_POLICY_CHANGED, reload); };
  }, [transport]);
  const save = async (enabled: boolean) => {
    if (!policy || busy) return;
    setBusy(true); setError(''); setNotice('');
    try { setPolicy(await transport.save(enabled, policy)); setNotice('已保存'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '连接限制保存失败'); }
    finally { setBusy(false); }
  };
  return <section className="execution-preferences-card" aria-label="模型网络访问">
    <h3>模型网络访问</h3>
    <SettingRow title="模型仅连接本机" description="开启后仅允许本机回环地址的模型连接，远程模型与故障切换会被拦截。">
      <Switch aria-label="模型仅连接本机" checked={policy?.enabled ?? false} disabled={!policy || busy}
        onCheckedChange={value => void save(value)} />
    </SettingRow>
    <p className="sub">这是全局模型连接限制，与模型页的“本地直连”分类独立；不会断开系统网络，本机服务也可能自行转发请求。</p>
    {error && <p role="alert">{error}<button type="button" disabled={busy} onClick={() => {
      setError(''); void transport.load().then(setPolicy).catch(cause => setError(String(cause)));
    }}>重新读取</button></p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
