import { SettingsDisclosure } from './SettingsDisclosure';
import { Switch } from './ui/Switch';
import { useEffect, useState } from 'react';
import { HelpDetails } from './HelpDetails';
import type { AgentSettings } from '../api/agentSettings';
import { fetchOfficialSearchStatus } from '../api/officialSearch';
import { SEARCH_PROVIDER_PRESETS } from '../api/webSearch';
import './search-settings.css';

interface SearchSettingsProps {
  settings: AgentSettings;
  onChange: (patch: Partial<AgentSettings>) => void;
}

export function SearchSettings({ settings, onChange }: SearchSettingsProps) {
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState('官网服务待检测');
  const [request, setRequest] = useState<AbortController | null>(null);
  useEffect(() => () => request?.abort(), [request]);
  const preset = SEARCH_PROVIDER_PRESETS.find(item => item.id === settings.webSearchProvider)
    ?? SEARCH_PROVIDER_PRESETS[0];
  const official = preset.id === 'official';
  const check = async () => {
    const controller = new AbortController();
    setRequest(controller);
    setChecking(true);
    try {
      const result = await fetchOfficialSearchStatus(controller.signal);
      if (!controller.signal.aborted) setStatus(result.message);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : '官网服务检测失败');
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  };
  return <div className="set-sec agent-settings-pane search-settings">
    <div className="settings-section-head">
      <div><h3>联网搜索</h3><div className="sub">Agent 按需查找公开资料；搜索摘要是不可信参考，不会绕过审批。</div></div>
      <Switch
        aria-label="开启联网搜索" checked={settings.webSearchEnabled}
        onCheckedChange={() => onChange({ webSearchEnabled: !settings.webSearchEnabled })} />
    </div>
    <div className="search-official-card">
      <div className="settings-section-head">
        <div><strong>官方搜索（默认）</strong><div className="sub">无需用户填写密钥，由官网网关连接搜索上游。</div></div>
        {official ? <span className="settings-state"><i aria-hidden="true" />当前使用</span> : <button className="btn" type="button"
          onClick={() => onChange({ webSearchProvider: 'official' })}>使用官方搜索</button>}
      </div>
      <p className="search-hint">仅发送关键词，不上传项目文件或模型密钥。</p>
      <HelpDetails label="搜索隐私与服务说明"><p className="search-hint">仅发送搜索关键词与结果条数到官网及搜索上游，不发送项目文件、对话、模型密钥或登录令牌。
        网关有共享限流和额度，不能保证所有时段可用；你可以关闭联网搜索或改用自己的供应商。</p><p>默认入口不代表上游已上线。检测只查询官网配置状态，不调用付费搜索；实际可用性以搜索请求为准。</p></HelpDetails>
      <div className="search-service-status"><span role="status" aria-live="polite">{status}</span>
        <button className="btn primary" type="button" disabled={checking} onClick={() => void check()}>
          {checking ? '检测中…' : '检测官网服务'}</button></div>

    </div>
    <SettingsDisclosure className="search-advanced" label="自定义搜索供应商（高级）" summary={official ? '未启用' : preset.label}>

      <div className="search-provider-grid">
        {SEARCH_PROVIDER_PRESETS.filter(item => item.id !== 'official').map(item => <button key={item.id}
          type="button" aria-label={'选择 ' + item.label} aria-pressed={preset.id === item.id}
          className={'search-provider-card ' + (preset.id === item.id ? 'current' : '')}
          onClick={() => onChange({ webSearchProvider: item.id,
            webSearchEndpoint: official ? settings.webSearchEndpoint : '' })}>
          <span className="search-provider-name">{item.label}</span><span className="search-provider-note">{item.note}</span>
          <span className="search-provider-need">{item.needsKey ? '需要 API Key' : '需自建支持 JSON 的实例'}</span>
        </button>)}
      </div>
      {!official && <div className="search-config">
        <label className="search-field"><span className="lbl">{preset.needsKey ? 'API Key' : '访问令牌（可选）'}</span>
          <input type="password" aria-label="搜索 API Key" autoComplete="off" value={settings.webSearchApiKey}
            onChange={event => onChange({ webSearchApiKey: event.target.value })} /></label>
        <label className="search-field"><span className="lbl">服务地址（留空使用供应商默认地址）</span>
          <input aria-label="搜索服务地址" value={settings.webSearchEndpoint}
            placeholder={preset.endpoint || '填写你自己的 HTTPS 搜索地址'}
            onChange={event => onChange({ webSearchEndpoint: event.target.value })} /></label>
        <div className="search-hint">自定义请求直接连接所选供应商，不经过官网网关。密钥沿用本机配置存储；
          自建 SearXNG 须开启 JSON，不自动使用公共实例。
          {preset.consoleUrl && <> · <a href={preset.consoleUrl} target="_blank" rel="noreferrer">供应商文档与密钥</a></>}</div>
      </div>}
    </SettingsDisclosure>
  </div>;
}
