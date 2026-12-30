import { useEffect, useState } from 'react';
import { loadExecutionPreferences, saveExecutionPreferences, type ExecutionPreferences } from '../api/executionPreferences';
import { Switch } from './ui/Switch';
import { SettingRow } from './SettingRow';
import './execution-preferences-settings.css';
import { ModelEgressSettings } from './ModelEgressSettings';
import type { ModelEgressTransport } from '../api/dataFlow';

/** 双端设置复用同一字段与保存屏障；保存失败不把界面开关冒充已授权。 */
export function ExecutionPreferencesSettings({ section, load = loadExecutionPreferences, save = saveExecutionPreferences, egress }: {
  section: 'security' | 'capabilities'; load?: () => Promise<ExecutionPreferences>;
  egress?: ModelEgressTransport;
  save?: (next: ExecutionPreferences, expected: ExecutionPreferences) => Promise<ExecutionPreferences>;
}) {
  const [baseline, setBaseline] = useState<ExecutionPreferences>();
  const [draft, setDraft] = useState<ExecutionPreferences>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const reload = async () => {
    setBusy(true); setError(''); setNotice('');
    try { const value = await load(); setBaseline(value); setDraft(value); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '权限设置读取失败'); }
    finally { setBusy(false); }
  };
  useEffect(() => { let active = true;
    void load().then(value => { if (active) { setBaseline(value); setDraft(value); } })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : '权限设置读取失败'); });
    return () => { active = false; };
  }, [load]);
  const commit = async () => {
    if (!draft || !baseline || busy) return;
    setBusy(true); setError(''); setNotice('');
    try { const value = await save(draft, baseline); setBaseline(value); setDraft(value); setNotice('已保存，下次任务生效'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '权限设置保存失败，草稿已保留'); }
    finally { setBusy(false); }
  };
  return <><section className="execution-preferences-card" aria-label={section === 'security' ? '安全与权限' : '电脑控制'}>
    <h3>{section === 'security' ? '资源访问' : '电脑控制'}</h3>
    {draft ? section === 'security' ? <>
      <SettingRow title="文件工具访问范围" description="文件工具按此范围检查路径。放手去做和许愿模式的命令使用当前账号权限；其他模式保留项目命令沙箱。">
        <select aria-label="默认资源访问范围" value={draft.accessScope} disabled={busy}
          onChange={event => setDraft({ ...draft, accessScope: event.target.value as 'project' | 'machine' })}>
          <option value="project">当前项目及已授权参考目录</option><option value="machine">本机当前账号可访问的资源</option>
        </select>
      </SettingRow><p className="sub">放手去做和许愿模式的命令可影响账号可访问的本机资源，显式禁止、预算和停止仍有效；不提升系统权限。</p>
    </> : <>
      <SettingRow title="允许 Agent 截屏并模拟鼠标键盘" description="默认关闭。开启后，执行任务可按需观察整个桌面和活动窗口，无需手动选择窗口。">
        <Switch aria-label="允许 Agent 截屏并模拟鼠标键盘" checked={draft.computerEnabled} disabled={busy}
          onCheckedChange={value => setDraft({ ...draft, computerEnabled: value })} />
      </SettingRow><p className="sub">仅在调用电脑工具时截屏；截图会发送给当前视觉模型。Windows 支持桌面观察和鼠标键盘，按 F8、停止或接管输入即可中止。对话与只读任务不会使用此能力。</p>
      <details><summary>系统权限与支持范围</summary><p className="sub">Windows 使用当前账号权限，不自动提权或进入安全桌面。macOS 原生适配尚未接入；录屏与辅助功能权限需在原生适配可用后到系统设置授权，开启此偏好不会使其立即可用。</p></details>
    </> : !error && <p role="status">正在读取设置…</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <div className="compact-actions"><button type="button" disabled={busy} onClick={() => void reload()}>重新读取</button>
      <button type="button" className="btn primary" disabled={busy || !draft || !baseline
        || draft.accessScope === baseline.accessScope && draft.computerEnabled === baseline.computerEnabled}
        onClick={() => void commit()}>{busy ? '保存中…' : '保存设置'}</button></div>
  </section>{section === 'security' && <ModelEgressSettings transport={egress} />}</>;
}
