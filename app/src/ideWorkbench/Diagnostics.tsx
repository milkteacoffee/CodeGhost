import { useRef, useState } from 'react';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import { SettingRow } from '../components/SettingRow';
import { Button } from '../components/ui/Button';
import { request, type ProviderConfiguration, type WorkbenchSettings } from './protocol';

/** 诊断只执行显式选择的本地检查，不导出个人配置或调用模型。 */
export function Diagnostics({ settings, runtime, pluginVersion, onConfiguration }: {
  settings: WorkbenchSettings; runtime?: string; pluginVersion?: string; onConfiguration: (value: ProviderConfiguration) => void;
}) {
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<Record<string, { ok: boolean; message: string }>>({});
  const running = useRef(false);
  async function check(kind: string) {
    if (running.current) { return; }
    running.current = true; setBusy(kind);
    try {
      let message: string;
      if (kind === 'configuration') {
        const value = await request<ProviderConfiguration>('inspect', { operation: 'configuration' });
        onConfiguration(value); message = `已读取 ${value.providers.length} 个供应商配置。`;
      } else if (kind === 'history') {
        const value = await request<{ total: number }>('inspect', { operation: 'workspace', payload: { action: 'sessionList', scope: 'all' } });
        if (!Number.isSafeInteger(value.total)) { throw new Error('当前核心不支持全部历史，请更新本地程序。'); }
        message = `历史目录可读，共 ${value.total} 个未归档会话；未读取正文。`;
      } else {
        const value = await request<{ message: string }>('probe', { kind, path: kind === 'cli' ? settings.executable : settings.nodeExecutable });
        message = value.message;
      }
      setResult(previous => ({ ...previous, [kind]: { ok: true, message } }));
    } catch (cause) { setResult(previous => ({ ...previous, [kind]: { ok: false, message: cause instanceof Error ? cause.message : '本次检查失败' } })); }
    finally { running.current = false; setBusy(''); }
  }
  const rows = (items: string[][]) => items.map(([kind, title, description]) => <div key={kind}>
    <SettingRow title={title} description={description}><Button disabled={Boolean(busy)} onClick={() => void check(kind)}>{busy === kind ? '检查中…' : '检查'}</Button></SettingRow>
    {result[kind] && <p className={result[kind].ok ? 'muted' : 'ide-notice'} role={result[kind].ok ? 'status' : 'alert'}>{result[kind].message}</p>}
  </div>);
  return <div className="support-pane">
    <SettingsDisclosure label="本地环境" icon="i-terminal">{rows([['cli', '本地 CodeGhost 程序', '检查程序路径与版本，PC 窗口无需打开。'], ['node', 'Node.js 工具路径', '检查配置的 Node 程序；不安装或修改环境。']])}</SettingsDisclosure>
    <SettingsDisclosure label="共享记录与配置" icon="i-folder">{rows([['configuration', '模型配置可读性', '重新读取本地配置，不请求供应商或模型。'], ['history', '历史目录可读性', '只检查目录，不读取、导出或删除会话正文。']])}</SettingsDisclosure>
    <SettingsDisclosure label="版本与恢复说明" icon="i-info"><SettingRow title="IDEA 插件" description={pluginVersion || '宿主未提供版本'}>{null}</SettingRow><SettingRow title="本地运行时" description={runtime || '尚未连接'}>{null}</SettingRow><p className="muted">读取失败时先检查本地程序路径，再重试记录与配置检查。升级 PC 程序和插件后可重新打开设置；保存失败时请先重试保存，避免丢失草稿。</p></SettingsDisclosure>
  </div>;
}
