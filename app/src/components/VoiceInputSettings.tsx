import { useEffect, useState } from 'react';
import { loadVoiceInputPreference, saveVoiceInputPreference, type VoiceInputMode, type VoiceInputPreference } from '../api/systemVoiceInput';
import { BoundedSelect } from './BoundedSelect';
import { SettingRow } from './SettingRow';

export function VoiceInputSettings({ onConfigure }: { onConfigure(): void }) {
  const [value, setValue] = useState<VoiceInputPreference>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const reload = async () => {
    setError(''); setBusy(true);
    try { setValue(await loadVoiceInputPreference()); }
    catch { setError('无法读取语音设置，请重新读取'); }
    finally { setBusy(false); }
  };
  useEffect(() => { let active = true;
    void loadVoiceInputPreference().then(next => { if (active) setValue(next); })
      .catch(() => { if (active) setError('无法读取语音设置，请重新读取'); });
    return () => { active = false; };
  }, []);
  const change = async (mode: VoiceInputMode) => {
    if (!value || busy) return;
    setBusy(true); setError(''); setNotice('');
    try { setValue(await saveVoiceInputPreference(mode, value)); setNotice('已保存'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '语音设置未保存'); }
    finally { setBusy(false); }
  };
  return <section aria-label="语音输入设置">
    <SettingRow title="语音输入" description="点击麦克风开始听写，再次点击结束。文字直接进入草稿，无需配置模型或 API Key。">
      <BoundedSelect aria-label="语音输入方式" value={value?.mode ?? 'system'} disabled={!value || busy}
        onChange={event => void change(event.target.value as VoiceInputMode)}>
        <option value="system">内联语音输入（默认）</option><option value="custom-asr">自定义转写服务</option>
      </BoundedSelect>
    </SettingRow>
    <p className="sub">优先使用宿主支持的识别；Windows使用已安装的中文本机听写，缺少时才使用系统在线听写。浏览器和在线服务可能需要联网。不保存录音，不使用任务模型。</p>
    {value?.mode === 'custom-asr' && <p className="sub">自定义服务沿用独立端点、费用确认与录音转写。<button type="button" className="btn ghost text-xs!" onClick={onConfigure}>配置转写服务</button></p>}
    {notice && <small role="status">{notice}</small>}
    {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => void reload()}>重新读取</button></p>}
  </section>;
}
